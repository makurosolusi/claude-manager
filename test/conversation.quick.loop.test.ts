import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { QuickRowView } from "../src/web/components/quick.row.tsx";
import { MORE_TRIES } from "../src/web/lib/conversation.quick.ts";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { CONV, type ConvState } from "../src/web/lib/conversation.vad.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { getQuickRow, withNote } from "../src/web/lib/quick.client.ts";
import { ClipQueue } from "../src/web/lib/voice.queue.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, clip, deliver, fx, LOUD, M, QUIET, useConversationFakes } from "./conversation.harness.ts";

// T-2373: the conversation asks /api/quick early; a say or steps end the turn at once, and the note decides what the manager gets.

useConversationFakes();

const calls: QuickCall[] = [];
/** The answers to go and more, in order; "hang" never answers; a number is an HTTP status. */
let answers: (QuickOut | "hang" | number | Promise<QuickOut>)[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  calls.length = 0;
  answers = [];
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input) !== "/api/quick") return inner(input as string, init);
    const c = JSON.parse(String(init!.body)) as QuickCall;
    calls.push(c);
    if (c.do !== "go" && c.do !== "more") return json({ kind: "pass", mac: "" });
    const a = answers.shift() ?? "hang";
    if (a === "hang") return new Promise<Response>(() => {});
    return typeof a === "number" ? json({ error: "no" }, a) : json(await a);
  }) as typeof fetch;
});

const did = (...names: QuickCall["do"][]) => calls.filter((c) => names.includes(c.do)).map((c) => c.do);
const later = () => {
  let answer!: (o: QuickOut) => void;
  const promise = new Promise<QuickOut>((r) => { answer = r; });
  return { promise, answer };
};
const steps = (o: Partial<QuickOut> = {}): QuickOut => ({ kind: "steps", mac: "Studio", line: 'app "Safari"', did: [], more: true, ...o });
const over = (o: Partial<QuickOut> = {}): QuickOut => ({ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false, ...o });

async function talk() {
  resetLiveOptions();
  fx.liveHere = "ready";
  const sent: string[] = [];
  const states: ConvState[] = [];
  const c = createConversation({ managerId: M, working: () => false, onNote: () => {}, onLive: () => {}, onState: (s) => states.push(s),
    // What the chat's send puts on the wire: the words, and the note as a bracketed line.
    send: async (t) => { const n = withNote(M, t, undefined); sent.push(n ? `${t}\n\n[${n}]` : t); return true; } });
  c.start();
  await advance(0);
  /** Speaks `text` and stops; returns at the start of the pause. */
  const say = async (text: string) => {
    fx.transcript = text;
    fx.level = LOUD;
    for (let t = 0; t < CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 1_000; t += 500) { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(500); }
    fx.level = QUIET;
  };
  return { c, sent, states, say, state: () => states.at(-1) };
}

describe("an order", () => {
  test("steps: the turn ends at once, the row shows it, nothing is sent, the mic listens", async () => {
    const h = await talk();
    const more = later();
    answers = [steps(), more.promise];
    await h.say("buka Safari");
    await advance(1_000);
    expect(did("hint", "go", "more")).toEqual(["hint", "go", "more"]);
    expect(h.sent).toEqual([]);
    expect(h.state()).toBe("listening");
    expect(getQuickRow()).toMatchObject({ heard: "buka Safari", mac: "Studio", step: "Open Safari", end: null });
    more.answer(over());
    await advance(5_000);
    expect(h.sent).toEqual([]);
    expect(getQuickRow()).toMatchObject({ end: { how: "done" }, did: ["Open Safari"] });
    expect(calls[0]!.do).toBe("start");
    expect(new Set(calls.map((c) => c.page)).size).toBe(1);
    await h.say("apa kabar");
    expect(getQuickRow()).toBeNull();
    h.c.stop(null);
  });

  test("steps that end with a note: his words go once with it", async () => {
    const h = await talk();
    answers = [steps(), over({ note: "Stopped at the second step", why: "not-found" })];
    await h.say("buka Safari");
    await advance(5_000);
    expect(h.sent).toEqual([`buka Safari\n\n[By voice (order ${calls[0]!.page}:1): Stopped at the second step]`]);
    expect(getQuickRow()!.end).toEqual({ how: "not-done", why: "what was asked for is not in that window" });
    h.c.stop(null);
  });

  test("berhenti during a move: one stop, the talk goes on, nothing is sent", async () => {
    const h = await talk();
    const more = later();
    answers = [steps(), more.promise];
    await h.say("buka Safari");
    await advance(1_000);
    await h.say("berhenti");
    await advance(5_000);
    expect(did("stop")).toEqual(["stop"]);
    expect(h.state()).not.toBe("off");
    expect(h.sent).toEqual([]);
    more.answer(over());
    await advance(0);
    h.c.stop(null);
  });

  test("berhenti when nothing moves: as today", async () => {
    const h = await talk();
    answers = [{ kind: "pass", mac: "" }];
    await h.say("berhenti");
    await advance(5_000);
    expect(did("stop")).toEqual([]);
    expect(h.state()).toBe("off");
    expect(h.sent).toEqual([]);
  });

  test("the conversation ends during steps: stop is sent, no message", async () => {
    const h = await talk();
    const more = later();
    answers = [steps(), more.promise];
    await h.say("buka Safari");
    await advance(1_000);
    h.c.stop(null);
    more.answer(over({ note: "stopped" }));
    await advance(1_000);
    expect(did("stop")).toEqual(["stop"]);
    expect(h.sent).toEqual([]);
    expect(getQuickRow()).toBeNull();
  });

  test("two orders: the row shows the newest, each note goes with its own words", async () => {
    const h = await talk();
    const first = later();
    answers = [steps(), first.promise, steps({ line: 'app "Notes"' })];
    await h.say("buka Safari");
    await advance(1_000);
    const second = later();
    answers.push(second.promise);
    await h.say("buka Notes");
    await advance(1_000);
    expect(getQuickRow()).toMatchObject({ heard: "buka Notes", step: "Open Notes" });
    first.answer(over({ note: "first note" }));
    await advance(100);
    second.answer(over({ note: "second note" }));
    await advance(100);
    const page = calls[0]!.page;
    const [one, two] = calls.filter((c) => c.do === "go").map((c) => c.turn);
    expect(h.sent).toEqual([`buka Safari\n\n[By voice (order ${page}:${one}): first note]`, `buka Notes\n\n[By voice (order ${page}:${two}): second note]`]);
    expect(getQuickRow()!.heard).toBe("buka Notes");
    h.c.stop(null);
  });

  test("final words that differ from the order's are sent once for it; the same words are not", async () => {
    for (const [final, sent] of [["buka Safari sekarang juga", ["buka Safari sekarang juga"]], ["buka Safari", []]] as const) {
      calls.length = 0;
      const h = await talk();
      const go = later();
      answers = [go.promise, over()];
      await h.say("buka Safari");
      await advance(1_000);
      fx.transcript = final;
      go.answer(steps());
      await advance(5_000);
      expect(calls.filter((c) => c.do === "words").map((c) => c.text)).toEqual([...sent]);
      h.c.stop(null);
      await advance(100);
    }
  });

  test("steps that arrive while he speaks on: one message, saying what is being done", async () => {
    const h = await talk();
    const go = later();
    answers = [go.promise, over()];
    await h.say("buka Safari");
    await advance(1_000);
    fx.level = LOUD;
    await advance(500);
    go.answer(steps());
    await advance(100);
    fx.level = QUIET;
    await advance(5_000);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toContain("Already being done on his Mac (Studio)");
    h.c.stop(null);
  });

  test("a more that keeps failing is given up with a line in the row", async () => {
    const h = await talk();
    answers = [steps(), ...Array<number>(MORE_TRIES).fill(500)];
    await h.say("buka Safari");
    await advance(10_000);
    expect(did("more")).toHaveLength(MORE_TRIES);
    expect(getQuickRow()!.end).toEqual({ how: "lost" });
    expect(h.sent).toEqual([]);
    h.c.stop(null);
  });
});

describe("the row in Indonesian", () => {
  beforeEach(() => setCurrentLang("id"));
  afterEach(() => setCurrentLang("en"));
  const html = () => renderToStaticMarkup(createElement(QuickRowView, { row: getQuickRow()! }));

  test("the running step and the end read as sentences; typed text and unsure steps", async () => {
    const h = await talk();
    const more = later();
    answers = [steps(), more.promise];
    await h.say("buka Safari");
    await advance(1_000);
    expect(html()).toContain("Buka Safari");
    expect(html()).toContain("animate-spin");
    more.answer(over({ did: ['app "Safari"', 'type "rahasia saya"'], unsure: ['fill "Nama" "Budi"'] }));
    await advance(5_000);
    // Two done steps and the end line's mark.
    expect(html().match(/lucide-check/g)).toHaveLength(3);
    expect(html().match(/belum pasti/g)).toHaveLength(1);
    expect(html()).toContain("Selesai");
    expect(html()).not.toMatch(/rahasia|Budi|app &quot;/);
    h.c.stop(null);
  });

  test.each([
    ["locked" as const, "Mac terkunci, belum ada yang dijalankan. Manager melanjutkan.<"],
    ["manager" as const, "Belum ada yang dijalankan. Manager melanjutkan.<"],
    [undefined, "Belum ada yang dijalankan. Manager melanjutkan.<"],
  ])("handed over, why %p", async (why, line) => {
    const h = await talk();
    answers = [steps(), over({ note: "The Mac is locked.", why, did: [] })];
    await h.say("buka Safari");
    await advance(5_000);
    expect(html()).toContain(line);
    h.c.stop(null);
  });

  test("an answer after Stop leaves it stopped", async () => {
    const h = await talk();
    const more = later();
    answers = [steps(), more.promise];
    await h.say("buka Safari");
    await advance(1_000);
    getQuickRow()!.stop();
    more.answer(over({ note: "cancelled", why: "cancelled" }));
    await advance(5_000);
    expect(getQuickRow()!.end).toEqual({ how: "stopped" });
    expect(html()).toContain("Dihentikan");
    h.c.stop(null);
  });
});

describe("words for the manager", () => {
  test("say: sent once with the note; the quick clip plays though the send settles the queue", async () => {
    const h = await talk();
    answers = [{ kind: "say", mac: "Studio", line: "Sedang tes.", note: "Already answered: Sedang tes." }];
    await h.say("kamu lagi apa?");
    deliver({ ...clip("q1", M), turn: "t1", seq: 0, quick: true } as ReturnType<typeof clip>);
    await advance(1_000);
    expect(h.sent).toEqual(["kamu lagi apa?\n\n[By voice: Already answered: Sedang tes.]"]);
    expect(h.states).toContain("speaking");
    h.c.stop(null);
  });

  test.each([404, 500, "hang" as const])("/api/quick %p: the words go as today, once, without a note", async (a) => {
    const h = await talk();
    answers = [a];
    await h.say("buka Safari");
    await advance(CONV.END_SILENCE_MS - 500);
    if (a !== "hang") expect(h.sent).toEqual([]);
    await advance(3_000);
    expect(h.sent).toEqual(["buka Safari"]);
    h.c.stop(null);
  });

  test("he speaks on after 0.5 s: drop, one message at the end", async () => {
    const h = await talk();
    answers = [{ kind: "pass", mac: "" }, { kind: "pass", mac: "" }];
    await h.say("buka Safari");
    await advance(500);
    await h.say("buka Safari di Mac");
    await advance(6_000);
    expect(did("drop").length).toBeGreaterThan(0);
    expect(h.sent).toEqual(["buka Safari di Mac"]);
    h.c.stop(null);
  });
});

test("settle keeps a quick sentence whose end came before its last clip", () => {
  const q = new ClipQueue();
  q.push({ id: "a", managerId: M, turn: "t1", seq: 0, quick: true }, 0);
  expect(q.next(0)).toBe("a");
  q.push({ id: "", managerId: M, turn: "t1", seq: 2, end: true, quick: true }, 0);
  q.settle(M);
  q.push({ id: "b", managerId: M, turn: "t1", seq: 1, quick: true }, 0);
  expect(q.next(0)).toBe("b");
});

test("the row shows Stop only while it runs", () => {
  const row = { managerId: M, turn: 1, page: "p1", heard: "buka Safari", mac: "Studio", step: "Open Safari", did: ["Press ⌘T"], unsure: [], end: null, stop: () => {} };
  const running = renderToStaticMarkup(createElement(QuickRowView, { row }));
  expect(running).toContain("Stop");
  expect(running).toContain("Studio");
  const done = renderToStaticMarkup(createElement(QuickRowView, { row: { ...row, end: { how: "done" } } }));
  expect(done).toContain("Done");
  expect(done).not.toContain("<button");
});
