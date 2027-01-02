import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickRowView } from "../src/web/components/quick.row.tsx";
import type { ActResult, AgentCall, Reason, Snap } from "../src/desktop/desktop.types.ts";
import { createQuickMode } from "../src/server/quick.mode.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { Exit } from "../src/host/chat.process.ts";
import { createQuickSession, type QuickChild, type QuickOutcome } from "../src/server/quick.session.ts";
import { createQuickSteps } from "../src/server/quick.steps.ts";
import { createQuickTurns, type QuickTurnsDeps } from "../src/server/quick.turns.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import type { QuickFacts } from "../src/voice/quick.words.ts";
import { desk, makeRig } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// Early spoken words on the real step runner, with a made-up session, Mac and clock. The numbers are the cases of the brief (task #509).

useTempHome();

const BUSY: QuickFacts = { busy: "running tests", sinceMs: 1_000, unanswered: [], lastReply: null, tasks: [], name: null };
const IDLE: QuickFacts = { ...BUSY, busy: null };
const SNAP = { id: "s1", app: "Finder", bundleId: "com.apple.finder", windowId: 1, title: "SECRET-SCREEN", display: { id: 1 }, nodes: [] } as unknown as Snap;
const SAFARI = 'app "Safari"', TAB = "key cmd+t", NEXT = 'click "Go"';

/** The look after the steps, where a test is not about it: right, unless the question tells of a step that failed. */
const judged = (prompt: string): string => (/\n(Not|May have been) done: /.test(prompt) ? "PASS" : "DONE");

type Ran = { stopAt?: number; why?: Reason; began?: true; unsure?: true };

/** `over`: takes the place of made-up parts, on the same clock. */
function rig(over: (after: QuickTurnsDeps["after"]) => Partial<QuickTurnsDeps> = () => ({})) {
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
    facts: BUSY as QuickFacts | null,
    /** Answers each question after steps at once; null: the test writes the answers (all of them: quick.follow.test.ts). */
    later: judged as ((prompt: string) => string) | null,
    heard: true as boolean,
    sayFails: null as Error | null,
    state: "ready",
    noSnap: false,
    user: null as { id: string; name: string } | null,
    /** How a list of steps goes; a promise holds it back. */
    onRun: (async () => ({})) as (texts: string[]) => Promise<Ran>,
    onSee: (async () => ({ ok: true, snap: SNAP })) as () => Promise<ActResult>,
    onWait: (async () => ({ ok: true })) as () => Promise<ActResult>,
    asks: [] as { prompt: string; onText: (chunk: string) => void; resolve: (o: QuickOutcome) => void }[],
    lists: [] as string[][],
    /** The words of the order, as the broker could read them at each list. */
    words: [] as (string | undefined)[],
    said: [] as string[],
    alerts: [] as string[],
    logs: [] as string[],
    looks: 0, interrupts: 0, starts: 0, stops: 0, factReads: 0,
    /** What the session writes; without `open` its answer ends there. */
    async write(text: string, o: { open?: true; how?: QuickOutcome } = {}) {
      const ask = r.asks.at(-1)!;
      ask.onText(text);
      if (!o.open) ask.resolve(o.how ?? "done");
      await settle();
    },
    async call(what: QuickCall["do"], turn: number, text?: string, page = "p1", gone?: AbortSignal, otherMs?: number): Promise<QuickOut> {
      // The mode and the closing sentence are added to what a spoken order always got: quick.mode.test.ts.
      const { mode: _mode, said: _said, ...out } = await turns.handle({ do: what, managerId: "m1", page, turn, ...(text === undefined ? {} : { text }), ...(otherMs === undefined ? {} : { otherMs }) }, gone);
      return out;
    },
    /** A hint that has been answered with `answer`. */
    async hint(turn: number, text: string, answer: string, page = "p1") {
      await r.call("hint", turn, text, page);
      await settle();
      await r.write(answer);
    },
    stop: () => turns.stop(),
    name: (prompt = "N", ms = 2_500) => turns.name("m1", prompt, ms),
    settled: (text: string, managerId = "m1") => turns.settled(managerId, text),
  };

  const broker = {
    view: () => ({ state: r.state, grants: { ax: true, screen: true }, user: r.user }) as never,
    async agent(call: AgentCall, signal?: AbortSignal, words?: () => string): Promise<ActResult> {
      if (call.do === "see") return (r.looks++, r.onSee());
      if (call.do === "wait") return r.onWait();
      if (call.do !== "run") return { ok: true };
      const steps = [...new Map(call.steps.map((s) => [s.line, s.text])).entries()];
      r.lists.push(steps.map(([, text]) => text));
      r.words.push(words?.());
      const cancelled = new Promise<Ran>((resolve) => signal?.addEventListener("abort", () => resolve({ stopAt: 0, why: "stopped" })));
      const got = await Promise.race([r.onRun(steps.map(([, text]) => text)), cancelled]);
      const at = got.stopAt ?? steps.length;
      const stop = got.stopAt === undefined ? {} : { stop: { line: steps[at]![0], why: { ok: false, refused: got.why!, message: "", ...(got.began ? { began: true } : {}) } } };
      return { ok: true, run: { id: "r", of: steps.length, ms: 1, more: false, left: [], snap: r.noSnap ? null : SNAP, done: steps.slice(0, at).map(([line]) => ({ line, ...(got.unsure ? { note: "sent, not proven" } : {}) })), ...stop } } as unknown as ActResult;
    },
  };
  const turns = createQuickTurns({
    session: {
      start: () => void r.starts++,
      ask(prompt, onText) {
        r.asks.at(-1)?.resolve("dropped");
        return new Promise((resolve) => {
          r.asks.push({ prompt, onText, resolve });
          if (!r.later || !prompt.includes("Does the screen show")) return;
          onText(r.later(prompt));
          resolve("done");
        });
      },
      interrupt: () => (r.interrupts++, r.asks.at(-1)?.resolve("dropped")),
      stop: async () => (r.stops++, r.asks.at(-1)?.resolve("dropped")),
    },
    mode: createQuickMode({ broker: { view: broker.view, status: async () => broker.view() }, mac: () => "Studio", now: () => now }),
    steps: createQuickSteps({ broker, mac: () => "Studio", after }),
    facts: async () => (r.factReads++, r.facts),
    async say(_id, text) {
      if (r.sayFails) throw r.sayFails;
      r.said.push(text);
      return r.heard;
    },
    alert: (id, text) => { expect(id).toBe("m1"); r.alerts.push(text); },
    past: { keep: () => {}, drop: () => {}, reword: () => {} }, // what is kept: quick.past.test.ts
    mac: () => "Studio", now: () => now, after, log: (line) => void r.logs.push(line), ...over(after),
  });
  return r;
}

const PASS = { kind: "pass", mac: "Studio" } as const;
const LATE = { ...PASS, late: true } as const;
const IN_THE_WAY = { ...PASS, busy: true } as const;
const HELD = { kind: "hold", mac: "Studio" } as const;
const hold = <T>() => Promise.withResolvers<T>();

test("HOLD written before go: go gets it at once, nothing is spoken, moved or told", async () => {
  for (const facts of [BUSY, IDLE]) {
    const r = rig();
    r.facts = facts;
    await r.hint(1, "tutup pintunya", "HOLD");
    expect([r.lists, r.said]).toEqual([[], []]);
    expect(await r.call("go", 1)).toEqual(HELD);
    await r.advance(60_000);
    expect([r.lists, r.said, r.alerts]).toEqual([[], [], []]);
  }
});

test("HOLD written after go answers it, also when go opened the turn", async () => {
  const r = rig();
  const go = r.call("go", 1, "halo apa kabar", "p1", undefined, 2_600);
  await r.settle();
  expect(r.asks[0]!.prompt).toContain("heard 3 s ago");
  await r.write("HOLD");
  expect(await go).toEqual(HELD);
});

test("a look that comes too late for the question: the first step is for the window in the question, not for the one in front", async () => {
  const r = makeRig(), mac = desk(r, [{ id: 6, pid: 10, title: "Letter" }, { id: 7, pid: 1, title: "Inbox" }]);
  const asks: { prompt: string; answer(text: string): void }[] = [], told: string[] = [];
  const turns = createQuickTurns({
    session: {
      start: () => {}, interrupt: () => {}, stop: async () => {},
      ask: (prompt, onText) => new Promise((resolve) => void asks.push({ prompt, answer: (text) => (onText(text), resolve("done")) })),
    },
    mode: createQuickMode({ broker: r.broker, mac: () => "Studio", now: r.rig.now }),
    steps: createQuickSteps({ broker: r.broker, mac: () => "Studio", after: r.deps.after }),
    facts: async () => BUSY, say: async () => true, alert: (_id, text) => void told.push(text),
    past: { keep: () => {}, drop: () => {}, reword: () => {} },
    mac: () => "Studio", now: r.rig.now, after: r.deps.after, log: (line) => void told.push(line),
  });
  const call = (what: QuickCall["do"], turn: number, text?: string) => turns.handle({ do: what, managerId: "m1", page: "p1", turn, text });
  await call("hint", 1, "halo");
  await r.rig.advance(100, 50);
  asks.at(-1)!.answer("PASS");
  await r.rig.advance(6_000, 250);
  mac.raise(7);
  const look = r.rig.on.see!;
  r.rig.on.see = (f) => new Promise((resolve) => void r.deps.after(1_500, () => resolve(look(f))));
  await call("hint", 2, "tulis x");
  await r.rig.advance(1_000, 50);
  expect(asks).toHaveLength(2);
  expect(asks[1]!.prompt).toContain("Letter");
  await r.rig.advance(1_000, 50);
  asks[1]!.answer('type "x"');
  const go = call("go", 2);
  await r.rig.advance(2_000, 50);
  expect(mac.sent).toEqual([]);
  expect(JSON.stringify([asks.map((a) => a.prompt), told, await go])).not.toMatch(/windowId|com\.apple/); // the window is told to nobody
  await call("stop", 2);
});

test("another voice told with a hint is in the question", async () => {
  const r = rig();
  await r.call("hint", 1, "halo", "p1", undefined, 2_600);
  await r.settle();
  expect(r.asks[0]!.prompt).toContain("heard 3 s ago");
});

test("HOLD after an order began leaves the rest to the manager", async () => {
  const r = rig();
  r.later = null;
  await r.hint(1, "x", `${SAFARI}\nLOOK`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  await r.write("HOLD");
  const out = await r.call("more", 1);
  expect([out.kind, out.why, out.did]).toEqual(["steps", "manager", [SAFARI]]);
});

test("1: go answers at the first step, more tells the rest, one alert and no note", async () => {
  const r = rig();
  const first = hold<Ran>();
  r.onRun = (texts) => (texts[0] === SAFARI ? first.promise : Promise.resolve({}));
  await r.call("hint", 1, "buka tab baru di Safari");
  await r.settle();
  await r.write(`${SAFARI}\n`, { open: true });
  expect(r.lists).toEqual([]); // nothing moves before go
  const go = r.call("go", 1, "Buka tab baru di Safari.");
  await r.advance(60);
  expect(await go).toEqual({ kind: "steps", mac: "Studio", did: [], line: SAFARI, more: true });
  const more = r.call("more", 1);
  await r.write(TAB);
  first.resolve({});
  await r.settle();
  let out = await more;
  if (out.more) out = await r.call("more", 1);
  expect(out).toEqual({ kind: "steps", mac: "Studio", did: [SAFARI, TAB], more: false });
  expect(r.lists).toEqual([[SAFARI], [TAB]]);
  expect(r.words.map((w) => w?.toLowerCase().replace(".", ""))).toEqual(["buka tab baru di safari", "buka tab baru di safari"]);
  await r.advance(60_000);
  expect(r.alerts).toEqual([`Voice order on his Mac (Studio), "buka tab baru di Safari": carried out, nothing more to do. Done: ${SAFARI}; ${TAB}.`]);
  expect(r.asks.length).toBe(2); // the order, and whether it worked
});

/** The row's list after a Stop that came with `out` on screen. */
const stoppedList = (out: QuickOut) => {
  const row = { managerId: "m1", page: "p1", turn: 1, heard: "buka",mac: out.mac, step: out.line ?? null, did: out.did ?? [], unsure: [], end: { how: "stopped" as const }, stop: () => {} };
  return renderToStaticMarkup(createElement(QuickRowView, { row }));
};

test("between two steps no line is sent, and each change wakes the waiting page", async () => {
  const r = rig();
  const first = hold<Ran>(), second = hold<Ran>();
  r.onRun = (texts) => (texts[0] === SAFARI ? first.promise : second.promise);
  await r.call("hint", 1, "buka tab baru di Safari");
  await r.settle();
  await r.write(`${SAFARI}\n`, { open: true });
  const go = r.call("go", 1);
  await r.advance(60);
  await go;

  let woken = undefined as QuickOut | undefined;
  void r.call("more", 1).then((out) => (woken = out));
  first.resolve({});
  await r.settle();
  expect(stoppedList(woken!)).not.toContain("sent, not sure");
  expect(woken).toEqual({ kind: "steps", mac: "Studio", did: [SAFARI], more: true });

  woken = undefined as QuickOut | undefined;
  void r.call("more", 1).then((out) => (woken = out));
  await r.write(`${TAB}\n`, { open: true });
  expect(woken).toEqual({ kind: "steps", mac: "Studio", did: [SAFARI], line: TAB, more: true });
  expect(stoppedList(woken!)).toContain("sent, not sure");
});

test("2: only the newest hint's answer comes out, also between two pages", async () => {
  const r = rig();
  await r.call("hint", 1, "buka");
  await r.settle();
  await r.call("hint", 2, "buka Safari");
  await r.settle();
  await r.write(SAFARI);
  expect(await r.call("go", 1, "buka")).toEqual(IN_THE_WAY);
  expect(r.lists).toEqual([]);
  const go = r.call("go", 2, "buka Safari");
  await r.advance(60);
  expect((await go).kind).toBe("steps");
  expect(r.lists).toEqual([[SAFARI]]);

  await r.hint(3, "satu", NEXT);
  await r.hint(1, "dua", "PASS", "p2");
  expect(await r.call("go", 3, "satu")).toEqual(PASS);
  expect(r.lists.length).toBe(1);
});

test("a turn another device replaces unjudged says so, before and after its go; a dropped one does not", async () => {
  const r = rig();
  await r.call("hint", 1, "mau kopi", "phone");
  const go = r.call("go", 1, "mau kopi", "phone");
  await r.settle();
  await r.call("hint", 1, "mau kopi", "mac");
  expect(await go).toEqual(IN_THE_WAY);
  await r.call("hint", 2, "atau teh", "phone");
  expect(await r.call("go", 1, "mau kopi", "mac")).toEqual(IN_THE_WAY);
  await r.call("drop", 2, undefined, "phone");
  await r.call("hint", 2, "halo", "mac");
  expect(await r.call("go", 2, "atau teh", "phone")).toEqual(PASS);
});

test("a turn judged as not for the manager and then replaced is not let through", async () => {
  const r = rig();
  await r.hint(1, "mau kopi", "HOLD", "phone");
  await r.call("hint", 1, "mau kopi", "mac");
  expect(await r.call("go", 1, "mau kopi", "phone")).toEqual(IN_THE_WAY);
});

test("3: a sentence is spoken only while the manager is busy, and only when he heard it", async () => {
  const r = rig();
  await r.hint(1, "lagi apa?", "SAY Sedang menjalankan tes.");
  expect(r.said).toEqual([]);
  expect(await r.call("go", 1, "lagi apa?")).toEqual({ kind: "say", mac: "Studio", line: "Sedang menjalankan tes.", note: 'Already said to him aloud: "Sedang menjalankan tes.". Do not repeat it; correct it only if it is wrong.' });
  for (const [facts, heard] of [[IDLE, true], [null, true], [BUSY, false]] as const) {
    const s = rig();
    [s.facts, s.heard] = [facts, heard];
    await s.hint(1, "lagi apa?", "SAY Tidak ada.");
    expect(await s.call("go", 1)).toEqual(PASS);
    expect(s.said.length).toBe(heard ? 0 : 1);
  }
});

test("4: PASS, prose, mixed answers and a session that fails are a plain pass; nothing moves", async () => {
  for (const [text, how, want] of [["PASS", "done", PASS], ["Tentu, saya buka.", "done", PASS], [`${SAFARI}\nPASS`, "done", PASS], [`${SAFARI}\nHOLD`, "done", PASS], [`${SAFARI}\n`, "failed", LATE], ["", "failed", LATE]] as const) {
    const r = rig();
    await r.call("hint", 1, "x");
    await r.settle();
    await r.write(text, { how });
    expect(await r.call("go", 1)).toEqual(want);
    await r.advance(60_000);
    expect([r.lists, r.said, r.alerts]).toEqual([[], [], []]);
  }
});

test("4: no answer in time is a pass, and what is written later moves nothing", async () => {
  const r = rig();
  await r.call("hint", 1, "buka Safari");
  await r.settle();
  const go = r.call("go", 1);
  await r.advance(3_500);
  expect(await go).toEqual(LATE);
  await r.write(SAFARI);
  await r.advance(1_000);
  expect(r.lists).toEqual([]);
});

test("4: a Mac that is off, locked or used by another agent is a plain pass from go", async () => {
  for (const set of [{ state: "off" }, { state: "locked" }, { user: { id: "a2", name: "Worker" } }]) {
    for (const open of [undefined, true] as const) { // the session is done, or still writes
      const r = rig();
      Object.assign(r, set);
      await r.call("hint", 1, "buka Safari");
      await r.settle();
      await r.write(`${SAFARI}\n${TAB}\n`, open ? { open } : {});
      expect(await r.call("go", 1)).toEqual(PASS);
      await r.advance(60_000);
      expect([r.lists, r.alerts]).toEqual([[], []]);
    }
  }
});

test("a first step refused after go was answered: more is a pass with a note, so the words are not lost", async () => {
  const r = rig();
  const slow = hold<Ran>();
  r.onRun = () => slow.promise;
  await r.hint(1, "buka Safari", SAFARI);
  const go = r.call("go", 1);
  await r.advance(60);
  expect((await go).more).toBe(true);
  slow.resolve({ stopAt: 0, why: "not-found" });
  let out = await r.call("more", 1);
  if (out.more) out = await r.call("more", 1); // the refused step leaving the line is news of its own
  expect(out).toEqual({ kind: "pass", mac: "Studio", did: [], why: "not-found", about: SAFARI, more: false, note: out.note! });
  expect(out.note).toContain("Nothing was done.");
});

test("the failed step is named after an unsure one, when begun, and before lines never sent", async () => {
  const [finder, arsip, a, b, c] = ['app "Finder"', 'click "Arsip"', 'click "A"', 'click "B"', 'click "C"'];
  for (const [lines, first, then, want] of [
    [[finder, arsip], { unsure: true }, { stopAt: 0, why: "ambiguous" }, { about: arsip, unsure: [finder], left: undefined }],
    [[finder, arsip], {}, { stopAt: 0, why: "covered", began: true }, { about: arsip, unsure: [arsip], left: undefined }],
    [[a, b, c], {}, { stopAt: 0, why: "not-found" }, { about: b, unsure: undefined, left: `${b}; ${c}` }],
  ] as const) {
    const r = rig();
    r.onRun = async (texts) => (texts[0] === lines[0] ? first : then);
    await r.hint(1, "buka arsip", lines.join("\n"));
    const go = r.call("go", 1);
    await r.advance(60);
    let out = await go;
    if (out.more) out = await r.call("more", 1);
    expect([out.about, out.unsure]).toEqual([want.about, want.unsure && [...want.unsure]]);
    if (want.left) expect(out.note).toContain(`Not done: ${want.left}.`);
  }
});

test("the failed step is told only when the reason is about a thing, and never typed text", async () => {
  for (const [why, line, about] of [
    ["ambiguous", 'click "Arsip"', 'click "Arsip"'], ["covered", 'click "Arsip"', 'click "Arsip"'], ["disabled", 'click "Arsip"', 'click "Arsip"'],
    ["changed", 'click "Arsip"', undefined], ["not-found", 'type "rahasia"', undefined], ["disabled", 'type "rahasia"', undefined],
  ] as const) {
    const r = rig();
    r.onRun = async (texts) => (texts[0] === SAFARI ? {} : { stopAt: 0, why });
    await r.hint(1, "buka Safari lalu arsip", `${SAFARI}\n${line}`);
    const go = r.call("go", 1);
    await r.advance(60);
    let out = await go;
    if (out.more) out = await r.call("more", 1);
    expect([out.why, out.about]).toEqual([why, about]);
  }
});

test("5: a failed or doubtful step ends with a note that names what is done and what is left; the alert does not repeat it", async () => {
  for (const began of [undefined, true] as const) {
    const r = rig();
    r.onRun = async (texts) => (texts[0] === SAFARI ? {} : { stopAt: 0, why: "not-found", ...(began ? { began } : {}) });
    await r.hint(1, "buka Safari lalu Go", `${SAFARI}\n${TAB}\n${NEXT}`);
    const go = r.call("go", 1);
    await r.advance(60);
    let out = await go;
    if (out.more) out = await r.call("more", 1);
    // A step that had begun is in `unsure`, and is still the one named.
    expect(out).toEqual({ kind: "steps", mac: "Studio", more: false, why: "not-found", about: TAB, note: out.note!, did: [SAFARI], ...(began ? { unsure: [TAB] } : {}) });
    expect(out.note).toContain(`Done: ${SAFARI}. ${began ? `Sent, not sure it worked: ${TAB}. Not done: ${NEXT}.` : `Not done: ${TAB}; ${NEXT}.`} Why: nothing with that name`);
    expect((await r.call("more", 1)).note).toBe(out.note!); // the answer got lost on its way: asked again
    await r.call("told", 1);
    await r.advance(600_000);
    expect(r.alerts).toEqual([]);
  }
});

test("lines written after a step failed are named as not done", async () => {
  const r = rig();
  r.onRun = async (texts) => (texts[0] === SAFARI ? {} : { stopAt: 0, why: "covered" });
  await r.call("hint", 1, "x");
  await r.settle();
  const go = r.call("go", 1);
  await r.write(`${SAFARI}\n`, { open: true });
  await r.write(`${TAB}\n`, { open: true });
  expect((await go).kind).toBe("steps");
  await r.write(NEXT);
  expect((await r.call("more", 1)).note).toContain(`Not done: ${TAB}; ${NEXT}.`);
});

test("6: stop during step 2 cancels it, also with a newer turn number and after the last line was written", async () => {
  for (const open of [undefined, true] as const) {
    const r = rig();
    r.onRun = (texts) => (texts[0] === SAFARI ? Promise.resolve({}) : new Promise(() => {}));
    await r.call("hint", 1, "buka");
    await r.settle();
    const go = r.call("go", 1);
    await r.write(`${SAFARI}\n${NEXT}\n`, open ? { open } : {});
    await r.advance(60);
    expect((await go).more).toBe(true);
    const stop = r.call("stop", 7);
    await r.advance(600);
    expect((await stop).more).toBe(false);
    if (open) await r.write(`${TAB}\n`);
    expect(await r.call("more", 1)).toEqual({ kind: "steps", mac: "Studio", did: [SAFARI], more: false });
    await r.advance(60_000);
    expect(r.lists).toEqual([[SAFARI], [NEXT]]);
    expect(r.alerts.length).toBe(1);
    expect(r.alerts[0]).toContain(`he stopped it. Done: ${SAFARI}. Not done: ${NEXT}.`);
  }
});

test("8: the page goes away during the steps: they end, and the alert tells it once, in pieces that fit", async () => {
  const r = rig();
  const slow = hold<Ran>();
  r.onRun = (texts) => (texts[0] === SAFARI ? Promise.resolve({}) : slow.promise);
  await r.hint(1, "w".repeat(500), `${SAFARI}\n${TAB}\n${NEXT}`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  const left = new AbortController();
  const more = r.call("more", 1, undefined, "p1", left.signal);
  await r.settle();
  left.abort();
  await more;
  slow.resolve({ stopAt: 1, why: "changed" });
  await r.advance(29_000);
  expect(r.alerts).toEqual([]);
  await r.advance(2_000);
  expect(r.alerts.length).toBeGreaterThan(1);
  expect(r.alerts.every((a) => a.length <= 240)).toBe(true);
  expect(r.alerts.join("")).toContain(`Done: ${SAFARI}; ${TAB}. Not done: ${NEXT}. Why: the screen changed`);
  expect(await r.call("more", 1)).toEqual({ kind: "steps", mac: "Studio", did: [SAFARI, TAB], more: false });
});

test("more waits for news, 20 s at the latest; of an order nobody knows it warns the manager", async () => {
  const r = rig();
  r.onRun = () => new Promise(() => {});
  await r.hint(1, "x", SAFARI);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  let done = false;
  const more = r.call("more", 1).then((o) => ((done = true), o));
  await r.advance(19_000);
  expect(done).toBe(false);
  await r.advance(1_000);
  expect((await more).more).toBe(true);
  expect((await r.call("more", 99)).note).toContain("not known");
});

test("LOOK shows the screen again and goes on; a sentence after steps is spoken also for an idle manager", async () => {
  const r = rig();
  r.facts = IDLE;
  r.later = null;
  await r.hint(1, "buka Safari",`${SAFARI}\nLOOK`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  expect(r.asks.length).toBe(2);
  expect(r.asks[1]!.prompt).toContain(`Done:\n- ${SAFARI}`);
  expect(r.asks[1]!.prompt).toContain("<<<buka Safari>>>"); // the session may be a new one by now
  await r.write("SAY Sudah terbuka.");
  expect(r.said).toEqual(["Sudah terbuka."]);
  expect(await r.call("more", 1)).toEqual({ kind: "steps", mac: "Studio", did: [SAFARI], more: false });
});

test("after steps, PASS, a broken session, an unheard sentence and endless looks each end with a note", async () => {
  const cases: [string, QuickOut["why"], string, QuickOutcome?][] = [["PASS", "manager", "the rest is for the manager"], ["", "broke-off", "broke off", "failed"], ["SAY Sudah.", "unsaid", 'could not be said to him aloud: "Sudah."']];
  for (const [text, code, words, how] of cases) {
    const r = rig();
    r.heard = false;
    r.later = null;
    await r.hint(1, "x", `${SAFARI}\n${TAB}\nLOOK`);
    const go = r.call("go", 1);
    await r.advance(60);
    await go;
    await r.write(text, how ? { how } : {});
    if (how) await r.write(text, { how }); // asked once more
    const out = await r.call("more", 1);
    expect([out.why, out.did, out.line]).toEqual([code, [SAFARI, TAB], undefined]);
    expect(out.note).toContain(words);
  }
  // 13: the seventh answer is the last one.
  const r = rig();
  r.later = null;
  await r.hint(1, "x", `${SAFARI}\nLOOK`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  for (let i = 0; i < 6; i++) await r.write(`${NEXT}\nLOOK`);
  expect(r.asks.length).toBe(7);
  const out = await r.call("more", 1);
  expect(out.why).toBe("too-long");
  expect(out.note).toContain("it was not over after 7 answers");
});

test("a screen that cannot be read ends as no-screen", async () => {
  const r = rig();
  const slow = hold<Ran>();
  r.onRun = () => slow.promise;
  await r.hint(1, "x", `${SAFARI}\nLOOK`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  r.onSee = async () => ({ ok: false, refused: "helper", message: "" }) as unknown as ActResult;
  // The list comes back without a screen, so it has to be looked at.
  r.noSnap = true;
  slow.resolve({});
  await r.advance(1_000);
  const out = await r.call("more", 1);
  expect([out.why, out.did]).toEqual(["no-screen", [SAFARI]]);
  expect(out.note).toContain("the screen could not be read");
});

test("one step done, one unsure, then covered: both lists and the reason", async () => {
  const r = rig();
  r.onRun = async (texts) => (texts[0] === SAFARI ? {} : { stopAt: 0, why: "covered", began: true });
  await r.hint(1, "x", `${SAFARI}\n${TAB}`);
  const go = r.call("go", 1);
  await r.advance(60);
  let out = await go;
  if (out.more) out = await r.call("more", 1);
  expect(out).toEqual({ kind: "steps", mac: "Studio", did: [SAFARI], unsure: [TAB], why: "covered", about: TAB, more: false, note: out.note! });
});

test("another agent takes the Mac after one step: busy, with its name", async () => {
  const r = rig();
  r.onRun = async (texts) => {
    if (texts[0] === SAFARI) return {};
    r.user = { id: "a2", name: "Worker" };
    return { stopAt: 0, why: "busy" };
  };
  r.onWait = async () => ({ ok: false, refused: "busy", message: "" }) as unknown as ActResult;
  await r.hint(1, "x", `${SAFARI}\n${TAB}`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  await r.advance(125_000); // the broker's longest wait, and not so long that the ending goes out as an alert
  const out = await r.call("more", 1);
  expect([out.why, out.who, out.did]).toEqual(["busy", "Worker", [SAFARI]]);
});

test("go that gives up behind a running order says so once, and its words never move the Mac", async () => {
  const r = rig();
  const slow = hold<Ran>();
  r.onRun = () => slow.promise;
  await r.hint(1, "w".repeat(200), SAFARI);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  await r.call("hint", 2, "dua");
  const late = r.call("go", 2);
  await r.advance(3_500);
  expect(await late).toEqual({ ...IN_THE_WAY, note: `An earlier voice order is still running on his Mac (Studio): "${"w".repeat(119)}…". Nothing of these words was done.` });
  slow.resolve({});
  await r.advance(60_000);
  expect([r.lists, r.asks.some((a) => a.prompt.includes("<<<dua>>>"))]).toEqual([[[SAFARI]], false]);
  expect(r.alerts.join("")).not.toContain("earlier voice order");
});

test("a dropped turn never moves the Mac: before go, before its hint arrives, and after go", async () => {
  const r = rig();
  await r.call("hint", 1, "buka");
  await r.settle();
  await r.write(`${SAFARI}\n`, { open: true });
  await r.call("drop", 1);
  expect(await r.call("go", 1, "buka")).toEqual(PASS);
  await r.call("drop", 2);
  await r.call("hint", 2, "buka"); // overtaken on its way
  await r.settle();
  expect(r.asks.length).toBe(1);
  await r.call("hint", 3, "buka");
  await r.settle();
  const go = r.call("go", 3);
  await r.call("drop", 3);
  expect(await go).toEqual(PASS);
  await r.write(SAFARI);
  await r.advance(1_000);
  expect(r.lists).toEqual([]);
});

test("a drop while steps run is ignored", async () => {
  const r = rig();
  const slow = hold<Ran>();
  r.onRun = () => slow.promise;
  await r.hint(1, "x", `${SAFARI}\n${TAB}`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  await r.call("drop", 1);
  slow.resolve({});
  await r.settle();
  expect(r.lists).toEqual([[SAFARI], [TAB]]);
});

test("go with other words asks anew and lets that out; go that overtakes its hint does too, once", async () => {
  const r = rig();
  await r.hint(1, "buka", SAFARI);
  const go = r.call("go", 1, "buka Notes");
  await r.settle();
  expect(r.asks.length).toBe(2);
  expect(r.asks[1]!.prompt).toContain("<<<buka Notes>>>");
  await r.write("PASS");
  expect(await go).toEqual(PASS);
  const early = r.call("go", 2, "lagi apa");
  await r.call("hint", 2, "lagi apa");
  await r.settle();
  expect(r.asks.length).toBe(3);
  await r.write("SAY Tes.");
  expect((await early).kind).toBe("say");
  expect(r.lists).toEqual([]);
});

test("a second order waits for the end of the first and does not disturb it; too long is a pass", async () => {
  const r = rig();
  const slow = hold<Ran>();
  r.onRun = () => slow.promise;
  await r.call("hint", 1, "satu");
  await r.settle();
  const go = r.call("go", 1);
  await r.write(`${SAFARI}\n`, { open: true });
  await r.advance(60);
  await go;
  await r.call("hint", 2, "dua");
  const late = r.call("go", 2);
  await r.advance(3_500);
  expect((await late).note).toContain('"satu"');
  await r.call("hint", 3, "tiga");
  await r.settle();
  expect([r.asks.length, r.interrupts]).toEqual([1, 0]);
  await r.write("");
  slow.resolve({});
  await r.advance(10);
  // Without a go the next words don't cut the look short.
  expect(r.asks.map((a) => a.prompt.match(/<<<(.*)>>>/)![1])).toEqual(["satu", "satu", "tiga"]);
});

test("start reads ahead at most every 2 s; a hint uses a look of 5 s, waits 0.8 s for a new one, then takes the last", async () => {
  const r = rig();
  await r.call("start", 0);
  await r.call("start", 0);
  await r.settle();
  expect([r.starts, r.factReads, r.looks]).toEqual([2, 1, 1]);
  await r.advance(1_000);
  await r.call("hint", 1, "x");
  await r.settle();
  expect([r.factReads, r.looks]).toEqual([1, 1]);
  expect(r.asks[0]!.prompt).toContain("SECRET-SCREEN");
  r.onSee = () => new Promise(() => {});
  await r.advance(10_000);
  await r.call("hint", 2, "x");
  await r.advance(790);
  expect(r.asks.length).toBe(1);
  await r.advance(20);
  expect(r.asks[1]!.prompt).toContain("SECRET-SCREEN");
  await r.advance(60_000);
  await r.call("hint", 3, "x");
  await r.advance(810);
  expect(r.asks[2]!.prompt).toContain("No screen is given.");
});

test("a new conversation on the same page counts from the start again", async () => {
  const r = rig();
  await r.hint(5, "x", "PASS");
  await r.call("start", 0);
  await r.hint(1, "lagi apa", "SAY Tes.");
  expect((await r.call("go", 1)).kind).toBe("say");
});

test("the session rests after 5 min without a call, but not under a running order", async () => {
  const r = rig();
  await r.call("start", 0);
  await r.advance(299_000);
  await r.call("start", 0);
  await r.advance(299_000);
  expect(r.stops).toBe(0);
  await r.advance(1_000);
  expect(r.stops).toBe(1);
  r.onRun = () => new Promise(() => {});
  await r.hint(1, "x", SAFARI);
  const go = r.call("go", 1);
  await r.advance(400_000);
  await go;
  expect(r.stops).toBe(1);
});

test("the dashboard ends: the order is cancelled and the alert says how far it came", async () => {
  const r = rig();
  r.onRun = (texts) => (texts[0] === SAFARI ? Promise.resolve({}) : new Promise(() => {}));
  await r.hint(1, "x", `${SAFARI}\n${TAB}`);
  const go = r.call("go", 1);
  await r.advance(60);
  await go;
  const stop = r.stop();
  await r.advance(600);
  await stop;
  expect(r.alerts.join("")).toContain(`Done: ${SAFARI}. Not done: ${TAB}. Why: the dashboard was closed.`);
  expect(r.stops).toBe(1);
  const told = r.alerts.length;
  await r.stop();
  await r.advance(60_000);
  expect(r.alerts.length).toBe(told);
});

// "Answer at once" (T-2801): the same child names a part for a message. Here the session is the real one, only its process is made up.

/** One process: what it got, in order ("!": an interrupt), and the turn it works on. */
class Proc implements QuickChild {
  got: string[] = [];
  turn: string | null = null;
  stopped = false;
  private events = new Set<(e: UiEvent) => void>();
  private exits = new Set<(exit: Exit, open: []) => void>();
  send(text: string): void {
    if (this.turn !== null) throw new Error("a question during another one's turn");
    this.turn = text;
    this.got.push(text);
  }
  async interrupt() {
    this.got.push("!");
    if (this.turn !== null) this.end("interrupted");
    return "ack" as const;
  }
  async stop(): Promise<Exit> {
    this.stopped = true;
    return { code: 0, signal: null, reason: "stopped", stderrTail: "" } as Exit;
  }
  onEvent(cb: (e: UiEvent) => void) { this.events.add(cb); return () => void this.events.delete(cb); }
  onExit(cb: (exit: Exit, open: []) => void) { this.exits.add(cb); return () => void this.exits.delete(cb); }
  write(text: string): void { for (const cb of this.events) cb({ type: "delta", msgId: "m", kind: "text", text }); }
  end(error?: string): void {
    this.turn = null;
    for (const cb of this.events) cb({ type: "turn_end", subtype: "success", isError: !!error, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null, ...(error ? { error: { text: error, errors: [] } } : {}) } as UiEvent);
  }
  answer(text: string): void { this.write(text); this.end(); }
  die(): void { for (const cb of this.exits) cb({ code: 1, signal: null, reason: "crash", stderrTail: "" } as unknown as Exit, []); }
}

function shared(o: { room?: () => boolean; speaks?: () => boolean } = {}) {
  const procs: Proc[] = [], purposes: string[] = [];
  const r = rig((after) => ({
    ...o,
    session: createQuickSession({
      claudeBin: () => "claude", model: () => "m", system: "S", cwd: () => "/x", env: () => ({}), log: () => {},
      spawn: () => { procs.push(new Proc()); return procs.at(-1)!; },
      setTimer: (fn, ms) => after(ms, fn), clearTimer: (off) => (off as (() => void) | undefined)?.(),
      record: (purpose) => (purposes.push(purpose), () => {}),
    }),
  }));
  /** What the last process got, a question of a Conversation as his words in it. */
  const got = () => procs.at(-1)!.got.map((g) => g.match(/<<<(.*)>>>/)?.[1] ?? g);
  return Object.assign(r, { procs, purposes, got, proc: () => procs.at(-1)! });
}

test("name 1: the whole answer, trimmed and cut, under its own purpose; a question of a Conversation keeps its own", async () => {
  const r = shared();
  const name = r.name();
  r.proc().write(" LOOK halaman ");
  r.proc().answer("login\n");
  expect(await name).toBe("LOOK halaman login");
  for (const [text, want] of [["  \n", null], ["", null], ["x".repeat(400), "x".repeat(300)]] as const) {
    const again = r.name();
    r.proc().answer(text);
    expect(await again).toBe(want);
  }
  await r.call("hint", 1, "halo");
  await r.settle();
  expect(r.purposes).toEqual([...Array(4).fill("answer_at_once"), "voice_command"]);
  expect(r.procs.length).toBe(1);
});

test("name 2: null at once while a hint is read for or judged, and while an order runs; the child hears nothing of it", async () => {
  const r = shared();
  const slow = shared();
  slow.onSee = () => new Promise(() => {});
  await slow.call("hint", 1, "halo"); // still looks at the screen
  expect(await slow.name()).toBeNull();
  expect(slow.procs).toEqual([]);

  await r.call("start", 0);
  await r.call("hint", 1, "buka Safari");
  await r.settle();
  expect(await r.name()).toBeNull();
  r.onRun = () => new Promise(() => {});
  r.proc().answer(SAFARI);
  const go = r.call("go", 1);
  await r.advance(60);
  expect((await go).more).toBe(true);
  expect(await r.name()).toBeNull();
  expect(r.got()).toEqual(["buka Safari"]);
});

test("name 3: a hint or a go that comes meanwhile goes first, at once and uncut, and gets its answer", async () => {
  for (const what of ["hint", "go"] as const) {
    const r = shared();
    const name = r.name();
    const call = r.call(what, 1, "lagi apa");
    expect(r.got()).toEqual(["N", "!"]); // before the facts are read
    expect(await name).toBeNull();
    await r.settle();
    expect(r.got()).toEqual(["N", "!", "lagi apa"]);
    await r.advance(2_400); // the time of the name is over: nothing hits the question after it
    expect(r.got()).toEqual(["N", "!", "lagi apa"]);
    r.proc().answer("PASS");
    if (what === "hint") await call;
    expect(await (what === "go" ? call : r.call("go", 1))).toEqual(PASS);
    expect(r.procs.length).toBe(1);
  }
});

test("name 3: he begins to speak, or a judged turn becomes an order: the child is free before the next question", async () => {
  const r = shared();
  const first = r.name();
  await r.call("start", 0);
  expect([await first, r.proc().turn]).toEqual([null, null]);

  await r.call("hint", 1, "buka Safari");
  await r.settle();
  r.proc().answer(SAFARI);
  await r.settle();
  const second = r.name("N2");
  expect(r.proc().turn).toBe("N2");
  r.onRun = () => new Promise(() => {});
  const go = r.call("go", 1);
  expect([await second, r.proc().turn]).toEqual([null, null]);
  await r.advance(60);
  expect((await go).kind).toBe("steps");
});

test("name: what ends an older, judged turn leaves the name alone", async () => {
  const r = shared();
  await r.call("hint", 1, "halo");
  await r.settle();
  r.proc().answer("PASS");
  await r.settle();
  const name = r.name();
  await r.call("drop", 1);
  await r.call("stop", 1);
  r.proc().answer("PASS");
  expect(await name).toBe("PASS");
  expect(r.got()).toEqual(["halo", "N"]);
});

test("name 4: no whole answer in time is null, the child is told to stop once, and the next question works", async () => {
  const r = shared();
  const name = r.name("N", 1_000);
  r.proc().write("LOOK ha");
  await r.advance(1_000);
  expect(await name).toBeNull();
  expect(r.got()).toEqual(["N", "!"]);
  const next = r.name("N2");
  r.proc().answer("PASS");
  expect(await next).toBe("PASS");
  await r.advance(10_000);
  expect(r.got()).toEqual(["N", "!", "N2"]);
});

test("name 5: of two at once the first is null and the second gets its text", async () => {
  const r = shared();
  const first = r.name("N1", 1_000), second = r.name("N2", 2_000);
  expect(await first).toBeNull();
  await r.advance(1_500);
  r.proc().answer("LOOK x");
  expect(await second).toBe("LOOK x");
  expect(r.got()).toEqual(["N1", "!", "N2"]);
});

test("name: the child dies meanwhile, null, and the next question starts a new one", async () => {
  const r = shared();
  const name = r.name();
  r.proc().die();
  expect(await name).toBeNull();
  await r.call("hint", 1, "halo");
  await r.settle();
  expect([r.procs.length, r.got()]).toEqual([2, ["halo"]]);
});

test("name and ready after the end start no child; a name that waits at the end is null", async () => {
  const r = shared();
  const name = r.name();
  await r.stop();
  expect(await name).toBeNull();
  expect(await r.name()).toBeNull();
  await r.call("ready", 0);
  expect([r.procs.length, r.proc().stopped]).toEqual([1, true]);
});

test("name 6: ready twice is one child; it goes 5 minutes after the last use and reads nothing ahead", async () => {
  const r = shared();
  await r.call("ready", 0);
  await r.advance(240_000);
  await r.call("ready", 0);
  await r.advance(299_000);
  expect([r.procs.length, r.proc().stopped, r.factReads, r.looks]).toEqual([1, false, 0, 0]);
  await r.advance(1_000);
  expect(r.proc().stopped).toBe(true);
  const name = r.name();
  r.proc().answer("PASS");
  await name;
  await r.advance(299_000);
  expect(r.proc().stopped).toBe(false);
  await r.advance(1_000);
  expect([r.procs.length, r.proc().stopped]).toEqual([2, true]);
});

test("ready keeps no turn number: turn 1 after it works, and it does not reset a conversation", async () => {
  const r = shared();
  expect(await r.call("ready", 7, undefined, "new")).toEqual(PASS);
  await r.call("start", 1, undefined, "new");
  await r.call("hint", 1, "halo", "new");
  await r.settle();
  expect(r.got()).toEqual(["halo"]);
  await r.call("ready", 0, undefined, "new");
  await r.call("hint", 1, "basi", "new"); // late: still an old turn
  await r.settle();
  expect(r.got()).toEqual(["halo"]);
});

test("name 7: without room no child starts for ready or a name; with a child both work; spoken words never ask", async () => {
  let asked = 0;
  const r = shared({ room: () => (asked++, false) });
  await r.call("ready", 0);
  expect(await r.name()).toBeNull();
  expect([r.procs.length, asked]).toEqual([0, 2]);
  await r.call("start", 0);
  const name = r.name();
  r.proc().answer("PASS");
  expect(await name).toBe("PASS");
  await r.call("ready", 0);
  expect([r.procs.length, asked]).toEqual([1, 2]);
});

test("ready starts a child only when answer at once would speak", async () => {
  let speaks = false;
  const r = shared({ speaks: () => speaks });
  expect(await r.call("ready", 0)).toEqual(PASS);
  expect(r.procs.length).toBe(0);
  speaks = true;
  await r.call("ready", 0);
  expect(r.procs.length).toBe(1);
});

test("settled 8: waits for a released turn; a sentence counts for its words 60 s, for others 5 s, and for its manager only", async () => {
  const r = rig();
  expect(await r.settled("lagi apa")).toBe(false);
  await r.call("hint", 1, "Lagi apa?");
  await r.settle();
  expect(await r.settled("lagi apa")).toBe(false); // not released: nothing to wait for
  const go = r.call("go", 1);
  let got: boolean | undefined;
  const settled = r.settled("eh, lagi apa.").then((v) => (got = v));
  await r.settle();
  expect(got).toBeUndefined();
  await r.write("SAY Tes.");
  expect((await go).kind).toBe("say");
  expect(await settled).toBe(true);
  expect([await r.settled("lain"), await r.settled("lagi apa", "m2")]).toEqual([true, false]);
  await r.advance(30_000);
  expect([await r.settled("lain"), await r.settled("lagi apanya"), await r.settled("Eh lagi apa!")]).toEqual([false, false, true]);
  await r.advance(31_000);
  expect(await r.settled("lagi apa")).toBe(false);
});

test("settled 8: a turn that passed, was held, came late or was not heard is not; the wait ends with it", async () => {
  for (const answer of ["PASS", "HOLD", "SAY Tes."]) {
    const r = rig();
    r.heard = false;
    await r.call("hint", 1, "x");
    await r.settle();
    const go = r.call("go", 1), settled = r.settled("x");
    await r.write(answer);
    expect([(await go).kind === "say", await settled]).toEqual([false, false]);
  }
  const r = rig();
  await r.call("hint", 1, "x");
  await r.settle();
  const go = r.call("go", 1), settled = r.settled("x");
  await r.advance(3_500);
  expect([await go, await settled]).toEqual([LATE, false]);
});

test("settled 8: an order counts from its first round of steps on, one that moved nothing does not", async () => {
  const r = rig();
  r.later = null;
  const first = hold<Ran>(), rest = hold<Ran>();
  r.onRun = (texts) => (texts[0] === SAFARI ? first.promise : rest.promise);
  await r.hint(1, "buka Safari", `${SAFARI}\n${TAB}`);
  const go = r.call("go", 1);
  let got: boolean | undefined;
  void r.settled("buka safari").then((v) => (got = v));
  await r.advance(60);
  expect([(await go).kind, got]).toEqual(["steps", undefined]);
  first.resolve({});
  await r.settle();
  expect(got).toBeUndefined(); // the second step of the round still runs
  rest.resolve({});
  await r.advance(60);
  expect(got).toBe(true);
  expect(await r.name()).toBeNull(); // the order is not over: its look is still asked about

  const none = rig();
  none.onRun = async () => ({ stopAt: 0, why: "not-found" });
  await none.hint(1, "buka Safari", SAFARI);
  const went = none.call("go", 1), settled = none.settled("buka Safari");
  await none.advance(60);
  await went;
  expect(await settled).toBe(false);
});

test("his words, the screen and the steps are in no log, also when everything fails", async () => {
  const r = rig();
  const lines: string[] = [];
  const saved = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    r.sayFails = new Error("host is down");
    await r.hint(1, "RAHASIA", "SAY JAWABAN");
    expect(await r.call("go", 1)).toEqual(PASS);
    r.onRun = async () => { throw new Error("helper is gone"); };
    await r.hint(2, "RAHASIA", NEXT);
    await r.call("go", 2);
  } finally {
    console.error = saved;
  }
  expect(r.logs).toEqual(["quick turns: say for m1: host is down"]);
  expect([...r.logs, ...lines].join("\n")).not.toMatch(/RAHASIA|JAWABAN|SECRET|click/);
});
