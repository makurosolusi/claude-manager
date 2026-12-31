import { describe, expect, test } from "bun:test";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { Exit } from "../src/host/chat.process.ts";
import { createSecondLook, type PressQuestion } from "../src/server/desktop.second.ts";
import { createQuickSession, type QuickChild } from "../src/server/quick.session.ts";

class FakeChild implements QuickChild {
  sent: string[] = [];
  images: (readonly unknown[])[] = [];
  interrupts = 0;
  stops = 0;
  private events = new Set<(e: UiEvent) => void>();
  private exits = new Set<(exit: Exit, open: []) => void>();

  send(text: string, _uuid: string, images: readonly unknown[] = []): void {
    this.sent.push(text);
    this.images.push(images);
  }
  async interrupt() {
    this.interrupts++;
    return "ack" as const;
  }
  async stop(): Promise<Exit> {
    this.stops++;
    return { code: 0, signal: null, reason: "stopped", stderrTail: "" } as Exit;
  }
  onEvent(cb: (e: UiEvent) => void) {
    this.events.add(cb);
    return () => void this.events.delete(cb);
  }
  onExit(cb: (exit: Exit, open: []) => void) {
    this.exits.add(cb);
    return () => void this.exits.delete(cb);
  }

  answer(text: string, isError = false): void {
    if (text) for (const cb of this.events) cb({ type: "delta", msgId: "m", kind: "text", text });
    const e: UiEvent = {
      type: "turn_end", subtype: isError ? "error_during_execution" : "success", isError, costUsd: 0, durationMs: 1,
      terminalReason: null, userMessageUuid: null,
    };
    for (const cb of this.events) cb(e);
  }
}

function harness(opts: { spawnThrows?: boolean } = {}) {
  const children: FakeChild[] = [];
  const logs: string[] = [];
  const records: { purpose: string; why: string | null | undefined }[] = [];
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const setTimer = (fn: () => void, ms: number) => {
    const t = { at: now + ms, fn };
    timers.push(t);
    return t;
  };
  const clearTimer = (h: unknown) => void (timers = timers.filter((t) => t !== h));
  const log = (line: string) => void logs.push(line);
  const session = createQuickSession({
    claudeBin: () => "claude",
    model: () => "sonnet",
    system: "SYS",
    cwd: () => "/empty",
    env: () => ({}),
    spawn: () => {
      if (opts.spawnThrows) throw new Error("not installed");
      const c = new FakeChild();
      children.push(c);
      return c;
    },
    setTimer,
    clearTimer,
    log,
    name: "look",
    purpose: "press_check",
    turnsPerChild: 1,
    limits: { firstTextMs: 6_000, pictureMs: 6_000, turnMs: 6_000 },
    record: (purpose) => {
      const r: (typeof records)[number] = { purpose, why: undefined };
      records.push(r);
      return (end) => void (r.why = end.why);
    },
  });
  const look = createSecondLook({ session, setTimer, clearTimer, log });
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers.filter((t) => t.at <= now)) {
      if (!timers.includes(t)) continue;
      timers = timers.filter((x) => x !== t);
      t.fn();
    }
  };
  /** The child that was given the newest question. */
  const asked = () => children.filter((c) => c.sent.length).at(-1)!;
  return { look, children, logs, records, advance, asked, timers: () => timers.length };
}

/** Lets the look read an outcome and go on. */
const tick = () => new Promise((r) => setTimeout(r, 0));

const press = (more: Partial<PressQuestion> = {}): PressQuestion => ({
  app: "Mail", image: "V0lORE9X", size: [800, 600], px: [10.4, 20.6], crop: "Q1JPUA==", press: { on: "control", words: "pressing it" }, ...more,
});
const WHERE = "at x=10, y=21 (pixels of this 800x600 picture of the window, from its top left); it is in the middle of the second picture.";
const TWO = "Program: Mail. First picture: its window. Second picture: the part around one";
const ONE = "Program: Mail. The picture is its window.";
const image = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });

describe("the question", () => {
  const cases: [string, Partial<PressQuestion>, string, string[]][] = [
    ["a click", {}, `${TWO} control, ${WHERE} What does pressing it lead to?`, ["V0lORE9X", "Q1JPUA=="]],
    ["a key", { press: { on: "field", words: "pressing cmd+shift+k there" } }, `${TWO} field that has the focus, ${WHERE} What does pressing cmd+shift+k there lead to?`, ["V0lORE9X", "Q1JPUA=="]],
    ["a menu choice", { px: undefined, crop: undefined, press: { on: "menu", words: 'choosing "File > New" in the menu bar' } }, `${ONE} What does choosing "File > New" in the menu bar lead to?`, ["V0lORE9X"]],
    [
      "a protected program: one sentence more at the end",
      { guarded: true },
      `${TWO} control, ${WHERE} What does pressing it lead to? In this program one more word is possible: run = a command, a script or a program is started or ended, or a setting of this computer changes.`,
      ["V0lORE9X", "Q1JPUA=="],
    ],
    [
      "a long program name with quotes and control characters",
      { app: `A"\n\u0007${"b".repeat(80)}`, px: undefined, crop: undefined, press: { on: "menu", words: 'choosing "Go" in the menu bar' } },
      `Program: A${"b".repeat(59)}. The picture is its window. What does choosing "Go" in the menu bar lead to?`,
      ["V0lORE9X"],
    ],
  ];
  test.each(cases)("%s", async (_name, more, prompt, pictures) => {
    const h = harness();
    const a = h.look.ask(press(more));
    expect(h.asked().sent).toEqual([prompt]);
    expect(h.asked().images).toEqual([pictures.map(image)]);
    h.asked().answer("none");
    expect(await a).toBe("none");
  });
});

describe("the answer", () => {
  test.each([
    ["none", "none"],
    ["None.", "none"],
    ["**none**", "none"],
    ["run", "run"],
    ["Send", "send"],
    ["send.", "send"],
    ["The arrow opens a panel.\n\nnone", "none"],
    ["It opens a chat.\n\n**Send.**\n", "send"],
  ] as const)("%j is %s", async (text, leads) => {
    const h = harness();
    const a = h.look.ask(press());
    h.asked().answer(text);
    expect(await a).toBe(leads);
    expect(h.records).toEqual([{ purpose: "press_check", why: null }]);
  });

  test.each(["None of these fit exactly, it sends the message.", "none, or it sends", "It sends.\nNone of the others"])("%j is no none: nobody knows", async (text) => {
    const h = harness();
    const a = h.look.ask(press());
    h.asked().answer(text);
    await tick();
    h.asked().answer(text);
    expect(await a).toBeNull();
  });

  test("one retry for an unreadable answer, then null; no picture, app or answer is logged", async () => {
    const h = harness();
    const a = h.look.ask(press({ app: "SecretApp" }));
    h.asked().answer("It is not harmless, it would send.");
    await tick();
    h.asked().answer("");
    expect(await a).toBeNull();
    expect(h.records).toHaveLength(2);
    expect(JSON.stringify([h.logs, h.records])).not.toMatch(/SecretApp|V0lORE9X|Q1JPUA|harmless/);
    expect(h.timers()).toBe(0);
  });

  test("a failed first try is asked again", async () => {
    const h = harness();
    const a = h.look.ask(press());
    h.asked().answer("", true);
    await tick();
    h.asked().answer("pay");
    expect(await a).toBe("pay");
  });

  test("no retry after 3 s", async () => {
    const h = harness();
    const a = h.look.ask(press());
    h.advance(3_000);
    h.asked().answer("maybe");
    expect(await a).toBeNull();
    expect(h.records).toHaveLength(1);
  });
});

describe("limits and endings", () => {
  test("no child can start: null, one log line, no throw", async () => {
    const h = harness({ spawnThrows: true });
    expect(await h.look.ask(press())).toBeNull();
    expect(h.logs).toEqual(["look: starting claude failed: not installed"]);
  });

  test("no answer in 6 s: null, the child is ended and the work log says it was too long", async () => {
    const h = harness();
    const a = h.look.ask(press());
    h.advance(6_000);
    expect(await a).toBeNull();
    expect(h.children).toHaveLength(1);
    expect(h.children[0]!.stops).toBe(1);
    expect(h.records).toEqual([{ purpose: "press_check", why: "timeout" }]);
  });

  test("the 6 s hold for the retry too", async () => {
    const h = harness();
    const a = h.look.ask(press());
    h.advance(2_000);
    h.asked().answer("maybe");
    await tick();
    const second = h.asked();
    h.advance(4_000);
    expect(await a).toBeNull();
    expect(second.stops).toBe(1);
  });

  test("aborted while waiting: null at once, the child is interrupted and replaced", async () => {
    const h = harness();
    const signal = new AbortController();
    const a = h.look.ask(press(), signal.signal);
    signal.abort();
    expect(await a).toBeNull();
    const child = h.asked();
    expect(child.interrupts).toBe(1);
    child.answer("", true);
    expect(child.stops).toBe(1);
    expect(h.records).toHaveLength(1);
  });

  test("aborted before: nothing starts", async () => {
    const h = harness();
    expect(await h.look.ask(press(), AbortSignal.abort())).toBeNull();
    expect(h.children).toHaveLength(0);
  });

  test("each question gets its own child, started before the question came", async () => {
    const h = harness();
    h.look.warm();
    h.look.warm();
    expect(h.children).toHaveLength(1);
    const a = h.look.ask(press());
    h.children[0]!.answer("none");
    expect(await a).toBe("none");
    expect(h.children).toHaveLength(2);
    expect(h.children[1]!.sent).toEqual([]);
    const b = h.look.ask(press());
    expect(h.children[1]!.sent).toHaveLength(1);
    h.children[1]!.answer("call");
    expect(await b).toBe("call");
  });

  test("a new question gives the older one null", async () => {
    const h = harness();
    const a = h.look.ask(press());
    const b = h.look.ask(press());
    expect(await a).toBeNull();
    h.children[0]!.answer("", true);
    h.children[1]!.answer("leave");
    expect(await b).toBe("leave");
  });

  test("rest with nothing running, twice, and a later question works", async () => {
    const h = harness();
    await h.look.rest();
    await h.look.rest();
    const a = h.look.ask(press());
    h.asked().answer("accept");
    expect(await a).toBe("accept");
  });

  test("rest ends the running question and the child", async () => {
    const h = harness();
    const a = h.look.ask(press());
    await h.look.rest();
    expect(await a).toBeNull();
    expect(h.children[0]!.stops).toBe(1);
  });
});
