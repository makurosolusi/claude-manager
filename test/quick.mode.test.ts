import { expect, test } from "bun:test";
import type { ActResult, AgentCall, Reason, Snap } from "../src/desktop/desktop.types.ts";
import { createQuickMode, saysDone } from "../src/server/quick.mode.ts";
import type { QuickOutcome } from "../src/server/quick.session.ts";
import { createQuickSteps } from "../src/server/quick.steps.ts";
import { createQuickTurns } from "../src/server/quick.turns.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";

// The on screen mode and typed orders (T-2674), on the real step runner with a made-up session, Mac and clock. The numbers are the brief's cases.

const OPEN = 'app "Calculator"', NINE = 'click "9"', TWICE = 'double "9"';
const WORKS = "He works in: Calculator";
const NO_APP = '"Calculator" is not running.';

/** How a list goes: done, refused whole, or stopped at its first step. */
type Went = "done" | { refused: Reason; message?: string; at?: "list" | "step"; began?: true };

/** The look after the steps, where a test is not about it: right, unless the question tells of a step that failed. */
const judged = (prompt: string): string => (/\n(Not|May have been) done: /.test(prompt) ? "PASS" : "DONE");

function rig() {
  let now = 0, turn = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const settle = async () => { for (let i = 0; i < 5; i++) await Bun.sleep(0); };
  const after = (ms: number, fn: () => void) => {
    const t = { at: now + ms, fn };
    timers.push(t);
    return () => void (timers = timers.filter((x) => x !== t));
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    await settle();
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      now = Math.max(now, next.at);
      timers = timers.filter((t) => t !== next);
      next.fn();
      await settle();
    }
    now = end;
  };
  const r = {
    advance, settle,
    state: "ready",
    grants: { ax: true, screen: true },
    lost: null as string | null,
    asksState: async (): Promise<void> => {},
    browser: false,
    user: null as { id: string; name: string } | null,
    /** The program in front. */
    front: "Calculator",
    runs: (_behind: string | undefined, _texts: string[]): Went | Promise<Went> => "done",
    sees: (_behind: string | undefined): string | null => null, // a message: refused
    waits: async (): Promise<ActResult> => ({ ok: true }),
    lists: [] as { behind?: string; steps: string[] }[],
    looks: [] as (string | undefined)[],
    asks: [] as { prompt: string; onText: (chunk: string) => void; resolve: (o: QuickOutcome) => void }[],
    said: [] as string[],
    alerts: [] as string[],
    kept: [] as Record<string, unknown>[],
    call: (what: QuickCall["do"], more: Partial<QuickCall> = {}): Promise<QuickOut> => turns.handle({ do: what, managerId: "m1", page: "p1", turn, ...more }),
    /** Go for new words, answered by the session with each of `answers` in turn, then as `judged`, to its end. */
    async order(text: string, answers: string[], more: Partial<QuickCall> = {}): Promise<QuickOut> {
      turn++;
      const asked = r.asks.length;
      const go = r.call("go", { text, ...more });
      await settle();
      for (const [i, answer] of answers.entries()) {
        const ask = r.asks[asked + i]!;
        ask.onText(answer);
        ask.resolve("done");
        await settle();
      }
      const last = r.asks[asked + answers.length];
      if (last) {
        last.onText(judged(last.prompt));
        last.resolve("done");
        await settle();
      }
      await advance(60);
      const out = await go;
      return out.more ? r.call("more", more) : out;
    },
    typed: (text: string, answers: string[], more: Partial<QuickCall> = {}) => r.order(text, answers, { typed: true, ...more }),
    mode: (managerId = "m1") => mode.of(managerId),
    now: () => now,
    get store() { return mode; },
  };
  const view = () => ({ state: r.state, grants: r.grants, lost: r.lost, user: r.user }) as never;
  const snap = (app: string) => ({ id: "s1", app, bundleId: r.browser && app === "Safari" ? "com.apple.Safari" : "com.example.app", windowId: 1, title: "", display: { id: 1 }, nodes: [] }) as unknown as Snap;
  const broker = {
    view,
    async agent(call: AgentCall): Promise<ActResult> {
      if (call.do === "see") {
        r.looks.push(call.behind);
        const no = r.sees(call.behind);
        return no ? { ok: false, refused: "bad-input", message: no } : { ok: true, snap: snap(call.behind ?? r.front) };
      }
      if (call.do === "wait") return r.waits();
      if (call.do !== "run") return { ok: true };
      const steps = [...new Map(call.steps.map((s) => [s.line, s.text])).entries()], texts = steps.map(([, text]) => text);
      r.lists.push({ ...(call.behind ? { behind: call.behind } : {}), steps: texts });
      const went = await r.runs(call.behind, texts);
      const why = went === "done" ? null : { ok: false as const, refused: went.refused, message: went.message ?? "", ...(went.began ? { began: true as const } : {}) };
      if (why && went !== "done" && went.at !== "step") return why as ActResult;
      return { ok: true, run: { id: "r", of: steps.length, ms: 1, more: false, left: [], snap: snap(call.behind ?? r.front), done: why ? [] : steps.map(([line]) => ({ line })), ...(why ? { stop: { line: steps[0]![0], why } } : {}) } } as unknown as ActResult;
    },
  };
  const mode = createQuickMode({ broker: { view, status: async () => (await r.asksState(), view()) }, mac: () => "Studio", now: () => now });
  const turns = createQuickTurns({
    session: {
      start: () => {},
      ask: (prompt, onText) => new Promise((resolve) => void r.asks.push({ prompt, onText, resolve })),
      interrupt: () => r.asks.at(-1)?.resolve("dropped"),
      stop: async () => r.asks.at(-1)?.resolve("dropped"),
    },
    mode,
    steps: createQuickSteps({ broker, mac: () => "Studio", after }),
    facts: async () => ({ busy: "running tests", sinceMs: 1_000, unanswered: [], lastReply: null, tasks: [], name: null }),
    say: async (_id, text) => (r.said.push(text), true),
    alert: (_id, text) => void r.alerts.push(text),
    past: { keep: (id, item) => void r.kept.push({ id, ...item }), drop: () => {}, reword: () => {} },
    mac: () => "Studio", now: () => now, after, log: () => {},
  });
  return r;
}

const ON = { managerId: "m1", app: "Calculator", mac: "Studio" };
/** The mode is on, in Calculator. */
async function working() {
  const r = rig();
  await r.call("on", { app: "Calculator" });
  expect(r.mode()).toEqual(ON);
  return r;
}

test("1: after a spoken order opened a program, typed words are judged with it and done behind his page", async () => {
  const r = rig();
  expect(await r.order("buka kalkulator", [OPEN, "DONE"])).toEqual({ kind: "steps", mac: "Studio", did: [OPEN], more: false, mode: ON });
  expect(r.asks[0]!.prompt).not.toContain("typed these words");
  const out = await r.typed("10 x 9", [`${NINE}\nLOOK`, "SAY 90."]);
  expect(r.asks[2]!.prompt).toContain(WORKS);
  expect(r.asks[2]!.prompt).toContain("typed these words");
  expect(r.lists).toEqual([{ steps: [OPEN] }, { behind: "Calculator", steps: [NINE] }]);
  expect(out).toEqual({ kind: "steps", mac: "Studio", did: [NINE], more: false, said: "90.", mode: ON });
  expect(r.said).toEqual([]); // read, never heard
  expect(r.kept.at(-1)).toMatchObject({ words: "10 x 9", typed: true, end: "done", did: [NINE], said: "90." });
});

test("a spoken closing sentence is heard, and told to the page as well", async () => {
  const r = rig();
  expect((await r.order("buka kalkulator", [`${OPEN}\nLOOK`, "SAY Sudah."])).said).toBe("Sudah.");
  expect(r.said).toEqual(["Sudah."]);
});

test("2: typed words with the engine off pass at once and ask nobody", async () => {
  for (const state of ["off", "unsupported"]) {
    const r = await working();
    r.state = state;
    expect(await r.typed("10 x 9", [])).toEqual({ kind: "pass", mac: "Studio", mode: null });
    expect([r.asks.length, r.lists]).toEqual([0, []]);
  }
});

test("3: typed HOLD, or a sentence with no step, is one pass and nothing is spoken", async () => {
  for (const answer of ["HOLD", "SAY Tests run.", "PASS"]) {
    const r = await working();
    expect(await r.typed("apa kabar", [answer])).toEqual({ kind: "pass", mac: "Studio", mode: ON });
    expect([r.said, r.lists]).toEqual([[], []]);
    expect((await r.typed("apa kabar", [answer])).mode).toBeNull();
  }
});

test("4: two passes in a row end the mode; one done order between them keeps it", async () => {
  const r = await working();
  expect((await r.typed("a", ["PASS"])).mode).toEqual(ON);
  expect((await r.typed("9", [NINE])).mode).toEqual(ON);
  expect((await r.typed("b", ["PASS"])).mode).toEqual(ON);
  expect((await r.typed("c", ["PASS"])).mode).toBeNull();
});

test("5: \"selesai\" ends the mode without a model or a manager, and stays in the chat", async () => {
  const r = await working();
  expect(await r.typed("Selesai.", [])).toEqual({ kind: "steps", mac: "Studio", did: [], more: false, mode: null });
  expect(r.asks.length).toBe(0);
  expect(r.kept).toEqual([{ id: "m1", page: "p1", turn: 1, at: expect.any(String), words: "Selesai.", typed: true, mac: "Studio", end: "done", did: [], unsure: [] }]);
  // Without a mode it is judged like any words.
  expect(await r.typed("selesai", ["PASS"])).toEqual({ kind: "pass", mac: "Studio", mode: null });
  expect(r.asks.length).toBe(1);
});

test("5: what counts as done, and what does not", () => {
  for (const text of ["selesai", "Sudah!", "ok cukup", "udah ya", "Sudah selesai.", "that’s all", " STOP "]) expect([text, saysDone(text)]).toEqual([text, true]);
  for (const text of ["", "ya", "sudah?", "laporan selesai", "stop the music", "x".repeat(2_000)]) expect([text, saysDone(text)]).toEqual([text, false]);
});

test("5: done words stop the order that still runs, and it does not bring the mode back", async () => {
  const r = await working();
  const held = Promise.withResolvers<Went>();
  r.runs = () => held.promise;
  const first = r.call("go", { text: "9", typed: true, turn: 1 });
  await r.settle();
  r.asks[0]!.onText(NINE);
  r.asks[0]!.resolve("done");
  await r.advance(60);
  expect((await first).more).toBe(true);
  const done = r.call("go", { text: "selesai", typed: true, turn: 2 });
  await r.settle();
  held.resolve("done");
  await r.advance(1_000);
  expect((await done).mode).toBeNull();
  expect([r.mode(), r.lists.length]).toEqual([null, 1]);
});

test("6: five minutes without use end the mode", async () => {
  const r = await working();
  await r.advance(299_000);
  expect(r.mode()).toEqual(ON);
  await r.advance(1_000);
  expect(r.mode()).toBeNull();
});

test("7: the program was quit before the look: the mode ends and the words still get an answer", async () => {
  const r = await working();
  r.sees = (behind) => (behind ? NO_APP : null);
  expect(await r.typed("10 x 9", ["PASS"])).toEqual({ kind: "pass", mac: "Studio", mode: null });
  expect(r.asks[0]!.prompt).not.toContain(WORKS);
});

test("7: the program was quit before the steps: they are done in front, once, in the program opened again", async () => {
  const r = await working();
  r.runs = (behind) => (behind ? { refused: "bad-input", message: NO_APP } : "done");
  const out = await r.typed("9", [NINE]);
  expect(r.lists).toEqual([{ behind: "Calculator", steps: [NINE] }, { steps: [OPEN, NINE] }]);
  expect([out.kind, out.did, out.why]).toEqual(["steps", [NINE], undefined]);
});

test("a kept order names the program the mode holds when it ends, also one that started the mode", async () => {
  const r = rig();
  await r.order("buka kalkulator", [OPEN]);
  expect(r.kept.at(-1)).toMatchObject({ words: "buka kalkulator", app: "Calculator" });
  await r.typed("9", [NINE]);
  expect(r.kept.at(-1)).toMatchObject({ words: "9", app: "Calculator" });
});

test("a kept order names no program when no mode holds one as it ends", async () => {
  const r = rig();
  r.front = "";
  await r.order("tab baru", ["key cmd+t"]);
  expect(r.kept.at(-1)).toMatchObject({ words: "tab baru" });
  expect(r.kept.at(-1)).not.toHaveProperty("app");
  const gone = await working();
  // It closes after a step: the mode ends with the order.
  gone.runs = () => (gone.lists.length === 1 ? "done" : { refused: "bad-input", message: NO_APP });
  const go = gone.call("go", { text: "9", typed: true, turn: 1 });
  await gone.settle();
  gone.asks[0]!.onText(`${NINE}\nLOOK`);
  gone.asks[0]!.resolve("done");
  await gone.advance(60);
  await go;
  gone.asks[1]!.onText(NINE);
  gone.asks[1]!.resolve("done");
  await gone.settle();
  gone.asks[2]!.onText(judged(gone.asks[2]!.prompt));
  gone.asks[2]!.resolve("done");
  // Nobody asks for more, so the note goes unfetched and the order is kept as handed.
  await gone.advance(600_000);
  expect(gone.mode()).toBeNull();
  expect(gone.kept).toHaveLength(1);
  expect(gone.kept[0]).not.toHaveProperty("app");
});

test("8: the mode belongs to the manager whose order did the last step", async () => {
  const r = await working();
  expect((await r.typed("9", [NINE], { managerId: "m2" })).mode).toEqual({ ...ON, managerId: "m2" });
  expect([r.mode("m1"), r.mode("m2")?.managerId]).toEqual([null, "m2"]);
  // What another chat ends or passes leaves it on.
  await r.call("off");
  expect(r.mode("m2")).not.toBeNull();
});

test("9: on without the permission is a pass that says why; on twice and off without a mode are no errors", async () => {
  const r = rig();
  r.state = "needs-grant";
  r.grants = { ax: false, screen: false };
  expect(await r.call("on", { app: "Calculator" })).toEqual({ kind: "pass", mac: "Studio", why: "permission", mode: null });
  r.state = "ready";
  for (let i = 0; i < 2; i++) expect(await r.call("on", { app: "Calculator" })).toEqual({ kind: "pass", mac: "Studio", mode: ON });
  for (let i = 0; i < 2; i++) expect(await r.call("off")).toEqual({ kind: "pass", mac: "Studio", mode: null });
});

test("on without a name takes the program in front", async () => {
  const r = rig();
  r.front = "Notes";
  expect((await r.call("on")).mode?.app).toBe("Notes");
});

test("typed words open a program without a mode, and in a mode whose program is not known", async () => {
  for (const start of ["none", "browser"]) {
    const r = rig();
    r.front = "Safari";
    r.browser = true;
    if (start === "browser") expect((await r.call("on")).mode).toEqual({ ...ON, app: null });
    r.looks.length = 0;
    r.front = "Calculator";
    const out = await r.typed("buka kalkulator", [OPEN]);
    expect(r.asks[0]!.prompt).toContain("The screen was not looked at yet");
    expect(r.asks[0]!.prompt.includes("He works on the screen of Studio.")).toBe(start === "browser");
    expect([r.looks, r.lists]).toEqual([[undefined], [{ steps: [OPEN] }]]); // only the one after the steps
    expect([out.kind, out.did, out.mode]).toEqual(["steps", [OPEN], ON]);
  }
});

test("typed words end the mode when the Mac can't be used any more, not when that is only not known", async () => {
  const lost = await working();
  lost.lost = "ax";
  lost.grants = { ax: false, screen: true };
  expect(await lost.typed("9", [])).toEqual({ kind: "pass", mac: "Studio", mode: null });
  expect(lost.asks.length).toBe(0);
  const half = await working();
  half.state = "needs-grant";
  half.grants = { ax: true, screen: false };
  expect((await half.typed("9", [])).mode).toBeNull();
  // No answer of the helper yet: the view shows both as off.
  const unknown = await working();
  unknown.state = "needs-grant";
  unknown.grants = { ax: false, screen: false };
  expect(await unknown.typed("9", [])).toEqual({ kind: "pass", mac: "Studio", mode: ON });
  unknown.asksState = () => Promise.reject(new Error("no helper"));
  expect((await unknown.typed("9", [])).mode).toEqual(ON);
  unknown.asksState = () => new Promise(() => {});
  const slow = unknown.call("go", { text: "9", typed: true, turn: 9 });
  await unknown.advance(1_100);
  expect(await slow).toEqual({ kind: "pass", mac: "Studio", mode: ON });
});

test("after he ended the mode, lists of the manager leave it off while each comes within 2 minutes of the one before", async () => {
  for (const end of ["off", "selesai"]) {
    const r = await working();
    const list = async (cameMs = 0) => {
      const came = r.now();
      await r.advance(cameMs);
      return r.store.quiet("m1", came);
    };
    if (end === "off") await r.call("off");
    else await r.typed("selesai", []);
    for (let i = 0; i < 4; i++) {
      await r.advance(119_000);
      expect(await list()).toBe(true);
    }
    expect(await list(300_000)).toBe(true); // a long one: it came in time, and the next counts from its end
    await r.advance(119_000);
    expect(await list()).toBe(true);
    expect(r.store.quiet("m2", r.now())).toBe(false);
    await r.advance(120_000);
    expect(await list()).toBe(false);
  }
});

test("he turns the mode on again at once, by hand or with an order that did something; a list from before the end does not", async () => {
  const r = await working();
  const came = r.now();
  await r.advance(1_000);
  await r.call("off");
  expect(r.store.quiet("m1", came)).toBe(true);
  expect((await r.call("on", { app: "Calculator" })).mode).toEqual(ON);
  expect(r.store.quiet("m1", r.now())).toBe(false);
  await r.call("off");
  expect((await r.typed("buka kalkulator", [OPEN])).mode).toEqual(ON);
  expect(r.store.quiet("m1", r.now())).toBe(false);
  // Ended by passes, not by him.
  for (const text of ["a", "b"]) await r.typed(text, ["PASS"]);
  expect([r.mode(), r.store.quiet("m1", r.now())]).toEqual([null, false]);
});

test("10: another agent or his own hand is told in the mode, which stays on", async () => {
  const r = await working();
  r.user = { id: "agent-b", name: "Beta" };
  expect(r.mode()).toEqual({ ...ON, waits: "busy", who: "Beta" });
  r.user = null;
  for (const state of ["paused", "locked", "stopped"] as const) {
    r.state = state;
    expect(r.mode()).toEqual({ ...ON, waits: state });
  }
  r.state = "ready";
  expect(r.mode()).toEqual(ON);
});

test("11: a list that can't go behind goes in front once, with the program brought there", async () => {
  // Known before it is sent: a double click needs the window in front.
  const known = await working();
  expect((await known.typed("9 9", [`${NINE}\n${TWICE}`])).did).toEqual([NINE, TWICE]);
  const steps = known.lists.flatMap((l) => l.steps);
  expect(steps.filter((s) => s === TWICE)).toHaveLength(1);
  expect(steps.filter((s) => s === NINE)).toHaveLength(1);
  expect(known.lists.find((l) => l.steps.includes(TWICE))).toEqual({ steps: expect.arrayContaining([OPEN, TWICE]) });
  // Refused by the Mac before anything began.
  const told = await working();
  told.runs = (behind) => (behind ? { refused: "bad-input", at: "step" } : "done");
  expect((await told.typed("9", [NINE])).did).toEqual([NINE]);
  expect(told.lists).toEqual([{ behind: "Calculator", steps: [NINE] }, { steps: [OPEN, NINE] }]);
});

test("11: a step that began behind is never sent again in front", async () => {
  const r = await working();
  r.runs = () => ({ refused: "not-found", at: "step", began: true });
  const out = await r.typed("9", [NINE]);
  expect(r.lists).toEqual([{ behind: "Calculator", steps: [NINE] }]);
  expect([out.did, out.unsure, out.why]).toEqual([[], [NINE], "not-found"]);
});

test("the program's own app line is left out behind and told as done; alone it goes in front", async () => {
  const r = await working();
  expect((await r.typed("9 di kalkulator", [`${OPEN}\n${NINE}`])).did).toEqual([OPEN, NINE]);
  expect((await r.typed("tampilkan", [OPEN])).did).toEqual([OPEN]);
  expect(r.lists).toEqual([{ behind: "Calculator", steps: [NINE] }, { steps: [OPEN] }]);
});

test("his hand still on the keyboard: a typed order waits up to 15 s, then goes once", async () => {
  const r = await working();
  let paused = true;
  r.runs = () => (paused ? { refused: "paused" } : "done");
  const go = r.call("go", { text: "9", typed: true, turn: 1 });
  await r.settle();
  r.asks[0]!.onText(NINE);
  r.asks[0]!.resolve("done");
  await r.advance(60);
  expect((await go).more).toBe(true);
  paused = false;
  await r.advance(2_000);
  expect((await r.call("more", { turn: 1 })).did).toEqual([NINE]);
  expect(r.lists).toHaveLength(2); // refused whole, then done
  const never = await working();
  never.runs = () => ({ refused: "paused" });
  never.waits = async () => ({ ok: false, refused: "paused", message: "" });
  const late = never.call("go", { text: "9", typed: true, turn: 1 });
  await never.settle();
  never.asks[0]!.onText(NINE);
  never.asks[0]!.resolve("done");
  await never.advance(20_000);
  expect((await late).kind).toBe("steps");
  const out = await never.call("more", { turn: 1 });
  expect([out.kind, out.why, never.lists.length]).toEqual(["pass", "paused", 1]);
  expect(out.note).toStartWith("Order on his Mac");
});
