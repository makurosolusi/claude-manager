import { expect, test } from "bun:test";
import type { ActResult, AgentCall } from "../src/desktop/desktop.types.ts";
import { createQuickMode } from "../src/server/quick.mode.ts";
import { LOST_NOTE } from "../src/server/quick.notes.ts";
import type { QuickOutcome } from "../src/server/quick.session.ts";
import { createQuickSteps } from "../src/server/quick.steps.ts";
import { createQuickTurns } from "../src/server/quick.turns.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";

// Who tells the manager how a spoken order ended: the page with his words, or the dashboard. Made-up session, Mac and clock.

const ONE = 'app "Safari"', TWO = "key cmd+t", THREE = 'click "Go"';

type How = "done" | "not-found" | "never";

function rig() {
  let now = 0;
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
    /** How one step goes: done, refused, or no answer at all. */
    how: (_text: string): How | Promise<How> => "done",
    say: async (): Promise<boolean> => true,
    lists: [] as string[][],
    asks: [] as { prompt: string; onText: (chunk: string) => void; resolve: (o: QuickOutcome) => void }[],
    said: [] as string[],
    alerts: [] as string[],
    interrupts: 0,
    async write(text: string) {
      r.asks.at(-1)!.onText(text);
      r.asks.at(-1)!.resolve("done");
      await settle();
    },
    async call(what: QuickCall["do"], turn: number, text?: string): Promise<QuickOut> {
      const { mode: _mode, said: _said, ...out } = await turns.handle({ do: what, managerId: "m1", page: "p1", turn, ...(text === undefined ? {} : { text }) }); // both: quick.mode.test.ts
      return out;
    },
    /** A turn with these steps, sent and answered. */
    async order(turn: number, steps: string) {
      await r.call("hint", turn, "do it");
      await settle();
      await r.write(steps);
      const go = r.call("go", turn);
      await advance(60);
      if (r.asks.at(-1)!.prompt.includes("\nNot done: ")) await r.write("PASS"); // no other way is known
      return go;
    },
    stop: () => turns.stop(),
  };
  const broker = {
    view: () => ({ state: "ready", grants: { ax: true, screen: true }, user: null }) as never,
    async agent(call: AgentCall): Promise<ActResult> {
      if (call.do === "see") return { ok: true, snap: { id: "s1", app: "Safari", title: "", nodes: [] } } as unknown as ActResult;
      if (call.do !== "run") return { ok: true };
      const steps = [...new Map(call.steps.map((s) => [s.line, s.text])).entries()];
      r.lists.push(steps.map(([, text]) => text));
      const how = await r.how(steps[0]![1]);
      if (how === "never") return new Promise(() => {});
      const failed = how === "done" ? {} : { stop: { line: steps[0]![0], why: { ok: false, refused: how, message: "" } } };
      const done = how === "done" ? steps.map(([line]) => ({ line })) : [];
      return { ok: true, run: { id: "r", of: steps.length, ms: 1, more: false, left: [], done, ...failed } } as unknown as ActResult;
    },
  };
  const turns = createQuickTurns({
    session: {
      start: () => {},
      ask: (prompt, onText) => new Promise((resolve) => void r.asks.push({ prompt, onText, resolve })),
      interrupt: () => (r.interrupts++, r.asks.at(-1)?.resolve("dropped")),
      stop: async () => r.asks.at(-1)?.resolve("dropped"),
    },
    mode: createQuickMode({ broker: { view: broker.view, status: async () => broker.view() }, mac: () => "Studio", now: () => now }),
    steps: createQuickSteps({ broker, mac: () => "Studio", after }),
    facts: async () => ({ busy: "running tests", sinceMs: 1_000, unanswered: [], lastReply: null, tasks: [], name: null }),
    say: async (_id, text) => (r.said.push(text), r.say()),
    alert: (_id, text) => void r.alerts.push(text),
    past: { keep: () => {}, drop: () => {}, reword: () => {} }, // what is kept: quick.past.test.ts
    mac: () => "Studio", now: () => now, after, log: () => {},
  });
  return r;
}

const PASS = { kind: "pass", mac: "Studio" } as const;

/** An order with one step done and one refused: it ends with a note, fetched with more. */
async function noted() {
  const r = rig();
  r.how = (text) => (text === ONE ? "done" : "not-found");
  await r.order(1, `${ONE}\n${TWO}`);
  const out = await r.call("more", 1);
  expect(out.note).toContain(`Not done: ${TWO}.`);
  return { r, note: out.note! };
}

test("1: a note the page says it sent is never an alert, also not when the dashboard rests", async () => {
  const { r } = await noted();
  expect(await r.call("told", 1)).toEqual(PASS);
  await r.advance(600_000);
  await r.stop();
  expect(r.alerts).toEqual([]);
});

test("2: without told it is one alert after 2 minutes, or at rest when that comes first", async () => {
  const late = await noted();
  await late.r.advance(119_000);
  expect(late.r.alerts).toEqual([]);
  await late.r.advance(2_000);
  expect(late.r.alerts.join("")).toBe(late.note);
  const count = late.r.alerts.length;
  await late.r.advance(600_000);
  await late.r.stop();
  expect(late.r.alerts.length).toBe(count);

  const early = await noted();
  await early.r.stop();
  expect(early.r.alerts.join("")).toBe(early.note);
  await early.r.advance(600_000);
  expect(early.r.alerts.join("")).toBe(early.note);
});

test("3: asked twice, both answers carry the note, the 2 minutes start anew, and it is one debt", async () => {
  const { r, note } = await noted();
  await r.advance(100_000);
  expect((await r.call("more", 1)).note).toBe(note);
  await r.advance(100_000);
  expect(r.alerts).toEqual([]);
  await r.advance(600_000);
  expect(r.alerts.join("")).toBe(note);
});

test("4: untold alerts at once, and nothing more follows; of an unknown turn it says nothing", async () => {
  const { r, note } = await noted();
  expect(await r.call("untold", 9)).toEqual(PASS);
  expect(r.alerts).toEqual([]);
  expect(await r.call("untold", 1)).toEqual(PASS);
  expect(r.alerts.join("")).toBe(note);
  const count = r.alerts.length;
  await r.call("told", 1);
  await r.call("untold", 1);
  await r.advance(600_000);
  await r.stop();
  expect(r.alerts.length).toBe(count);
});

test("5: leave cancels a running order and tells once what is done and what is not sure", async () => {
  const r = rig();
  r.how = (text) => (text === ONE ? "done" : "never");
  await r.order(1, `${ONE}\n${TWO}\n${THREE}`);
  const leave = r.call("leave", 1);
  await r.advance(600);
  expect(await leave).toEqual(PASS);
  const told = r.alerts.join("");
  expect(told).toContain("cut off, it began too late");
  expect(told).toContain(`Done: ${ONE}. Sent, not sure it worked: ${TWO}. Not done: ${THREE}.`);
  expect((await r.call("more", 1)).note).toBeUndefined();
  await r.advance(600_000);
  await r.stop();
  expect(r.alerts.join("")).toBe(told);
});

test("leave after the order ended: an owed note becomes the cut-off alert only when something moved", async () => {
  const still = rig();
  const refused = Promise.withResolvers<"not-found">();
  still.how = () => refused.promise;
  await still.order(1, ONE);
  refused.resolve("not-found");
  await still.settle();
  await still.write("PASS");
  let out = await still.call("more", 1);
  if (out.more) out = await still.call("more", 1); // the refused step leaving the line is news of its own
  expect(out.note).toContain("Nothing was done.");
  await still.call("leave", 1);
  await still.advance(600_000);
  expect(still.alerts).toEqual([]);

  const { r } = await noted();
  await r.call("leave", 1);
  expect(r.alerts.join("")).toContain("cut off");
  const count = r.alerts.length;
  await r.advance(600_000);
  expect(r.alerts.length).toBe(count);
});

test("6: go after leave of the same turn passes and sends no step", async () => {
  const r = rig();
  await r.call("leave", 1);
  expect(await r.call("go", 1, "do it")).toEqual(PASS);
  await r.call("hint", 2, "do it");
  await r.settle();
  await r.write(ONE);
  await r.call("leave", 2);
  expect(await r.call("go", 2, "do it")).toEqual(PASS);
  await r.advance(600_000);
  expect([r.lists, r.alerts, r.asks.length]).toEqual([[], [], 1]);
});

test("7: leave of a waiting turn does not touch the order that runs", async () => {
  const r = rig();
  r.how = () => "never";
  await r.order(1, ONE);
  await r.call("hint", 2, "other");
  const go = r.call("go", 2);
  await r.call("leave", 2);
  expect(await go).toEqual(PASS);
  const more = r.call("more", 1);
  await r.advance(20_000);
  expect((await more).more).toBe(true);
  expect([r.interrupts, r.alerts]).toEqual([0, []]);
});

const HEARD = 'Already said to him aloud: "Tests run.". Do not repeat it; correct it only if it is wrong.';

test("leave after an answered sentence tells the manager once", async () => {
  const r = rig();
  await r.call("hint", 1, "what now?");
  await r.settle();
  await r.write("SAY Tests run.");
  expect((await r.call("go", 1)).kind).toBe("say");
  expect(r.alerts).toEqual([]);
  await r.call("leave", 1);
  await r.call("leave", 1);
  await r.advance(600_000);
  await r.stop();
  expect(r.alerts).toEqual([HEARD]);
});

test("leave while the sentence is still being spoken tells the manager once", async () => {
  const r = rig();
  const heard = Promise.withResolvers<boolean>();
  r.say = () => heard.promise;
  await r.call("hint", 1, "what now?");
  await r.settle();
  await r.write("SAY Tests run.");
  const go = r.call("go", 1);
  await r.settle();
  await r.call("leave", 1);
  heard.resolve(true);
  await r.settle();
  await r.call("leave", 1);
  expect(await go).toEqual(PASS);
  expect(r.alerts).toEqual([HEARD]);
});

test("untold of an order that was asked about but is unknown tells the manager once", async () => {
  const r = rig();
  expect((await r.call("more", 3)).note).toBe(LOST_NOTE);
  await r.call("untold", 3);
  await r.call("untold", 3);
  expect(r.alerts.join("")).toBe(LOST_NOTE);
});

test("told of an unknown order leaves nothing to alert", async () => {
  const r = rig();
  await r.call("more", 3);
  await r.call("told", 3);
  await r.call("untold", 3);
  await r.stop();
  expect(r.alerts).toEqual([]);
});

test("8: a sentence that comes 2.5 s after go is not begun", async () => {
  const r = rig();
  await r.call("hint", 1, "what now?");
  await r.settle();
  const go = r.call("go", 1);
  await r.advance(2_500);
  await r.write("SAY Tests run.");
  expect(await go).toEqual(PASS);
  expect([r.said, r.alerts]).toEqual([[], []]);
});

test("8: a sentence spoken for a turn that is over by then is told to the manager once", async () => {
  const r = rig();
  const heard = Promise.withResolvers<boolean>();
  r.say = () => heard.promise;
  await r.call("hint", 1, "what now?");
  await r.settle();
  await r.write("SAY Tests run.");
  const go = r.call("go", 1);
  await r.advance(3_600);
  expect(await go).toEqual(PASS);
  heard.resolve(true);
  await r.advance(600_000);
  expect(r.alerts).toEqual(['Already said to him aloud: "Tests run.". Do not repeat it; correct it only if it is wrong.']);
});
