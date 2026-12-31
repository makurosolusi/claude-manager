import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActResult, AgentCall, Reason } from "../src/desktop/desktop.types.ts";
import { createQuickMode } from "../src/server/quick.mode.ts";
import { createQuickPast, withoutTyped } from "../src/server/quick.past.ts";
import type { QuickOutcome } from "../src/server/quick.session.ts";
import { createQuickSteps } from "../src/server/quick.steps.ts";
import { createQuickTurns } from "../src/server/quick.turns.ts";
import type { QuickCall, QuickOut, QuickPast } from "../src/voice/quick.types.ts";

// Which ended orders his chat shows later: the real store and step runner, a made-up session, Mac and clock. The numbers are the brief's cases.

const ONE = 'app "Safari"', TWO = "key cmd+t";
const tempFile = () => join(mkdtempSync(join(tmpdir(), "cm-past-")), "voice-orders.json");

function rig(file = tempFile()) {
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
  const logs: string[] = [];
  const past = createQuickPast({ file, log: (line) => void logs.push(line) });
  const r = {
    advance, settle, past, logs, file,
    how: (_text: string): "done" | Reason | "never" | Promise<"done"> => "done",
    alerts: [] as string[],
    asks: [] as { onText: (chunk: string) => void; resolve: (o: QuickOutcome) => void }[],
    list: () => past.list("m1"),
    call: (what: QuickCall["do"], turn = 1, text?: string): Promise<QuickOut> =>
      turns.handle({ do: what, managerId: "m1", page: "p1", turn, ...(text === undefined ? {} : { text }) }),
    async order(steps: string, turn = 1) {
      await r.call("hint", turn, "do it");
      await settle();
      r.asks.at(-1)!.onText(steps);
      r.asks.at(-1)!.resolve("done");
      await settle();
      const go = r.call("go", turn);
      await advance(60);
      return go;
    },
    /** Asks until the order is over. */
    async over(turn = 1) {
      let out = await r.call("more", turn);
      while (out.more) out = await r.call("more", turn);
      return out;
    },
    stop: () => turns.stop(),
    open: (managerId = "m1") => turns.open(managerId),
  };
  const broker = {
    view: () => ({ state: "ready", grants: { ax: true, screen: true }, user: null }) as never,
    async agent(call: AgentCall, signal?: AbortSignal): Promise<ActResult> {
      if (call.do === "see") return { ok: true, snap: { id: "s1", app: "Safari", title: "", nodes: [] } } as unknown as ActResult;
      if (call.do !== "run") return { ok: true };
      const steps = [...new Map(call.steps.map((s) => [s.line, s.text])).entries()];
      const cancelled = new Promise<"stopped">((resolve) => signal?.addEventListener("abort", () => resolve("stopped")));
      const want = r.how(steps[0]![1]);
      const how = await Promise.race([want === "never" ? new Promise<never>(() => {}) : want, cancelled]);
      const failed = how === "done" ? {} : { stop: { line: steps[0]![0], why: { ok: false, refused: how, message: "", ...(how === "stopped" ? { began: true } : {}) } } };
      const done = how === "done" ? steps.map(([line]) => ({ line })) : [];
      return { ok: true, run: { id: "r", of: steps.length, ms: 1, more: false, left: [], done, ...failed } } as unknown as ActResult;
    },
  };
  const turns = createQuickTurns({
    session: {
      start: () => {},
      ask: (prompt, onText) => new Promise((resolve) => {
        r.asks.push({ onText, resolve });
        if (!prompt.includes("Does the screen show")) return;
        // The look after the steps: right, unless one of them failed.
        onText(prompt.includes("\nNot done: ") ? "PASS" : "DONE");
        resolve("done");
      }),
      interrupt: () => r.asks.at(-1)?.resolve("dropped"),
      stop: async () => r.asks.at(-1)?.resolve("dropped"),
    },
    mode: createQuickMode({ broker: { view: broker.view, status: async () => broker.view() }, mac: () => "Studio", now: () => now }),
    steps: createQuickSteps({ broker, mac: () => "Studio", after }),
    facts: async () => ({ busy: "running tests", sinceMs: 1_000, unanswered: [], lastReply: null, tasks: [], name: null }),
    say: async () => true,
    alert: (_id, text) => void r.alerts.push(text),
    past,
    mac: () => "Studio", now: () => now, after, log: (line) => void logs.push(line),
  });
  return r;
}

const base = { page: "p1", turn: 1, at: "1970-01-01T00:00:00.000Z", words: "do it", mac: "Studio" };
const item = (turn: number, over: Partial<QuickPast> = {}): QuickPast => ({ ...base, turn, at: new Date(turn * 1000).toISOString(), end: "done", did: [ONE], unsure: [], ...over });

/** An order that ends with a note: the second step is not found. */
async function noted() {
  const r = rig();
  r.how = (text) => (text === ONE ? "done" : "not-found");
  await r.order(`${ONE}\nclick "Arsip"`);
  expect((await r.over()).note).toBeDefined();
  return r;
}

test("1: an order carried out is kept as done, with his words, steps and time", async () => {
  const r = rig();
  await r.order(`${ONE}\n${TWO}`);
  await r.over();
  expect(r.list()).toEqual([{ ...base, app: "Safari", end: "done", did: [ONE, TWO], unsure: [] }]);
});

test("2: stopped by him, the step under way is in unsure", async () => {
  const r = rig();
  r.how = (text) => (text === ONE ? "done" : "never");
  await r.order(`${ONE}\n${TWO}`);
  const stop = r.call("stop");
  await r.advance(600);
  await stop;
  expect(r.list()).toEqual([{ ...base, app: "Safari", end: "stopped", did: [ONE], unsure: [TWO] }]);
});

test("3: a note the page sent is not kept", async () => {
  const r = await noted();
  await r.call("told");
  await r.advance(600_000);
  await r.stop();
  expect(r.list()).toEqual([]);
});

test("4: untold, 2 minutes, an unfetched note and closing each keep it as handed, with why", async () => {
  const handed = { ...base, app: "Safari", end: "handed" as const, did: [ONE], unsure: [], why: "not-found" as const, about: 'click "Arsip"' };
  const untold = await noted();
  await untold.call("untold");
  expect(untold.list()).toEqual([handed]);

  const late = await noted();
  await late.advance(119_000);
  expect(late.list()).toEqual([]);
  await late.advance(2_000);
  expect(late.list()).toEqual([handed]);

  const unfetched = rig();
  unfetched.how = (text) => (text === ONE ? "done" : "not-found");
  await unfetched.order(`${ONE}\nclick "Arsip"`);
  await unfetched.advance(31_000);
  expect(unfetched.list()).toEqual([handed]);

  const closed = rig();
  closed.how = (text) => (text === ONE ? "done" : "never");
  await closed.order(`${ONE}\n${TWO}`);
  const stop = closed.stop();
  await closed.advance(600);
  await stop;
  expect(closed.list().map((o) => [o.end, o.why])).toEqual([["handed", "closing"]]);
});

test("5: told while it still runs: neither a good end nor an untold note is kept, and the alert goes as before", async () => {
  for (const then of ["done", "not-found"] as const) {
    const r = rig();
    const slow = Promise.withResolvers<"done">();
    r.how = (text) => (text === ONE ? slow.promise : then);
    await r.order(`${ONE}\n${TWO}`);
    await r.call("told");
    slow.resolve("done");
    await r.settle();
    await r.over();
    await r.call("untold");
    await r.advance(600_000);
    expect(r.alerts.join("")).toContain(then === "done" ? "carried out" : `Not done: ${TWO}.`);
    expect(r.list()).toEqual([]);
  }
});

test("6: told after it was kept removes it, also when rest has forgotten the order", async () => {
  for (const rested of [false, true]) {
    const r = rig();
    await r.order(ONE);
    await r.over();
    if (rested) await r.advance(300_000);
    expect(r.list().length).toBe(1);
    await r.call("told");
    expect(r.list()).toEqual([]);
  }
});

test("7: leave while running or after the end keeps nothing", async () => {
  const running = rig();
  running.how = (text) => (text === ONE ? "done" : "never");
  await running.order(`${ONE}\n${TWO}`);
  const leave = running.call("leave");
  await running.advance(600);
  await leave;
  expect(running.list()).toEqual([]);

  for (const rested of [false, true]) {
    const r = rig();
    await r.order(ONE);
    await r.over();
    if (rested) await r.advance(300_000);
    await r.call("leave");
    expect(r.list()).toEqual([]);
  }

  const owed = await noted();
  await owed.call("leave");
  await owed.advance(600_000);
  expect(owed.list()).toEqual([]);
});

test("words: before the end and after it the order is kept with the final words; an unknown one does nothing", async () => {
  const before = rig();
  const slow = Promise.withResolvers<"done">();
  before.how = () => slow.promise;
  await before.order(ONE);
  await before.call("words", 1, "do it, all of it");
  slow.resolve("done");
  await before.over();
  expect(before.list().map((o) => o.words)).toEqual(["do it, all of it"]);

  for (const rested of [false, true]) {
    const after = rig();
    await after.order(ONE);
    await after.over();
    if (rested) await after.advance(300_000);
    await after.call("words", 1, "do it, all of it");
    expect(createQuickPast({ file: after.file, log: () => {} }).list("m1").map((o) => o.words)).toEqual(["do it, all of it"]);
    await after.call("words", 7, "nobody");
    expect(after.list().map((o) => [o.turn, o.words])).toEqual([[1, "do it, all of it"]]);
  }
});

test("open: while an order of that chat runs or its note is owed", async () => {
  const running = rig();
  const slow = Promise.withResolvers<"done">();
  running.how = () => slow.promise;
  expect(running.open()).toBe(false);
  await running.order(ONE);
  expect([running.open(), running.open("m2")]).toEqual([true, false]);
  slow.resolve("done");
  await running.over();
  expect(running.open()).toBe(false);

  const owed = await noted();
  expect(owed.open()).toBe(true);
  await owed.call("untold");
  expect(owed.open()).toBe(false);
});

test("an order that moved nothing and went back as a pass is never kept", async () => {
  const r = rig();
  r.how = () => "denied"; // no other way may be tried, so go can still answer pass
  expect((await r.order(ONE)).kind).toBe("pass");
  await r.advance(600_000);
  await r.stop();
  expect(r.list()).toEqual([]);
});

test("8: typed text is left out of the kept lines", () => {
  const cases: [string, string][] = [
    ['type "rahasia \\"dua\\" kata"', 'type "…"'], ["type rahasia", 'type "…"'], ["type 'rahasia' in \"Letter\"", 'type "…" in "Letter"'],
    ['fill "Name" "Budi"', 'fill "Name" "…"'], ['fill field "Name" #2 "Budi \\" Raya" in "Letter"', 'fill field "Name" #2 "…" in "Letter"'], ["fill 12 Budi", 'fill 12 "…"'],
    ["press cmd-t", "press cmd-t"], [TWO, TWO], ['click "Go"', 'click "Go"'],
    ['type "rahasia', "type"], ['type"rahasia kata"', "type"], ["type rahasia kata", "type"], ['fill "Name" "Budi" rahasia', "fill"], ['fill "Name"', "fill"], ['"type" "rahasia"', ""],
  ];
  for (const [line, want] of cases) expect([line, withoutTyped(line)]).toEqual([line, want]);
});

test("8: typed text reaches neither the list nor the file", async () => {
  const r = rig();
  r.how = (text) => (text.startsWith("fill") ? "not-found" : "done");
  await r.order('type "RAHASIA"\nfill "Name" "SANDI"');
  await r.over();
  await r.call("untold");
  expect(r.list()).toMatchObject([{ did: ['type "…"'], about: 'fill "Name" "…"' }]);
  expect(readFileSync(r.file, "utf8")).not.toMatch(/RAHASIA|SANDI/);
  expect(statSync(r.file).mode & 0o777).toBe(0o600);
});

test("9: a missing or damaged file is an empty list, and the next keep works", () => {
  for (const content of [undefined, "", "{not json", "null", "[1]", '{"m1":5}', '{"m1":[null,{"page":1}]}']) {
    const file = tempFile();
    if (content !== undefined) writeFileSync(file, content);
    const logs: string[] = [];
    const past = createQuickPast({ file, log: (line) => void logs.push(line) });
    expect(past.list("m1")).toEqual([]);
    expect(logs.join("")).not.toContain("not json");
    past.keep("m1", item(1));
    expect(createQuickPast({ file, log: () => {} }).list("m1")).toEqual([item(1)]);
  }
});

test("the program is stored with the order; older ones stay valid, and a value that is no text is dropped alone", () => {
  const file = tempFile();
  writeFileSync(file, JSON.stringify({ m1: [item(1), { ...item(2), app: 5 }, item(3, { app: "Calculator" })] }));
  const list = createQuickPast({ file, log: () => {} }).list("m1");
  expect(list).toEqual([item(1), item(2), item(3, { app: "Calculator" })]);
  expect(list[1]).not.toHaveProperty("app");
});

test("10: the newest 50 of a chat, oldest first, and 50 chats; the same page and turn replaces", () => {
  const past = createQuickPast({ file: tempFile(), log: () => {} });
  past.keep("other", item(1000));
  for (let i = 51; i >= 1; i--) past.keep("m1", item(i));
  expect(past.list("m1").map((o) => o.turn)).toEqual(Array.from({ length: 50 }, (_, i) => i + 2));
  past.keep("m1", item(3, { words: "again" }));
  expect(past.list("m1").length).toBe(50);
  expect(past.list("m1")[1]!.words).toBe("again");
  for (let i = 0; i < 49; i++) past.keep(`c${i}`, item(2000 + i));
  expect(past.list("m1")).toEqual([]); // its newest order was the oldest of all chats
  expect(past.list("other")).toEqual([item(1000)]);
});

test("12: a new store on the same file has the same list", async () => {
  const r = rig();
  await r.order(ONE);
  await r.over();
  expect(createQuickPast({ file: r.file, log: () => {} }).list("m1")).toEqual(r.list());
});

test("a file that cannot be written is logged without words, and the order goes on", async () => {
  const blocked = tempFile();
  writeFileSync(blocked, "");
  const r = rig(join(blocked, "voice-orders.json")); // its folder is a file
  await r.order(ONE);
  expect((await r.over()).did).toEqual([ONE]);
  expect(r.alerts.join("")).toContain("carried out");
  expect(r.logs.join("\n")).toContain("quick past: saving");
  expect(r.logs.join("\n")).not.toMatch(/do it|Safari/);
});
