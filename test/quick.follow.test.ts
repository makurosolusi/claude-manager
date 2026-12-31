import { expect, spyOn, test } from "bun:test";
import type { ActResult, AgentCall, Reason } from "../src/desktop/desktop.types.ts";
import { createQuickMode } from "../src/server/quick.mode.ts";
import type { QuickOutcome } from "../src/server/quick.session.ts";
import { createQuickSteps } from "../src/server/quick.steps.ts";
import { createQuickTurns } from "../src/server/quick.turns.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";

// The look after every list of steps: the real turns and step runner on a made-up Mac with one calculator, whose display the steps
// change, and a made-up session and clock. The numbers are the cases of the brief (task #709).

const APP = 'app "Calculator"', SUM = 'type "10*9="', CLEAR = 'click "Clear"', NINE = 'click "9"';
const PICTURE = "UElDVFVSRQ==";
const ASKED = "Does the screen show what he asked for?";

/** Longer than an order waits for the Mac, and shorter than an ending waits to be fetched. */
const WAITED_MS = 122_000;

/** began: the step stopped on its way. */
type Refused = { why: Reason; message?: string; began?: true };

function rig() {
  let now = 0, snaps = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const settle = async () => { for (let i = 0; i < 8; i++) await Bun.sleep(0); };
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
    /** What the display of the calculator shows. */
    display: "0",
    /** The program in front; typed orders work behind the page of the dashboard. */
    front: "Google Chrome",
    picture: true,
    /** What a step does to the display, or why it can't be done; a promise holds it back. */
    does: (_step: string): Refused | void | Promise<Refused | void> => {},
    /** Steps that go out with nothing to show that they worked. */
    unproven: [] as string[],
    /** Why a look shows no window. */
    unseen: null as Refused | null,
    /** What waiting for the Mac ends with. */
    waits: null as Refused | null,
    lists: [] as { behind?: string; snap?: string; steps: string[] }[],
    /** The steps that were done; a list also holds those behind a refused one. */
    ran: [] as string[],
    sees: [] as { image?: boolean; behind?: string }[],
    asks: [] as { prompt: string; picture?: string; onText: (chunk: string) => void; resolve: (o: QuickOutcome) => void }[],
    said: [] as string[], alerts: [] as string[], logs: [] as string[],
    kept: [] as Record<string, unknown>[],
    interrupts: 0,
    /** The question that waits for an answer. */
    question: () => r.asks.at(-1)!,
    async write(text: string, how: QuickOutcome = "done") {
      r.question().onText(text);
      r.question().resolve(how);
      await settle();
    },
    call: (what: QuickCall["do"], turn = 1, more: Partial<QuickCall> = {}): Promise<QuickOut> => turns.handle({ do: what, managerId: "m1", page: "p1", turn, ...more }),
    /** His words and the first answer; it comes back when the question about the screen is out. */
    async order(text: string, answer: string, more: Partial<QuickCall> = {}, turn = 1) {
      const go = r.call("go", turn, { text, ...more });
      await settle();
      await r.write(answer);
      await advance(60);
      return go;
    },
    async over(turn = 1) {
      let out = await r.call("more", turn);
      while (out.more) out = await r.call("more", turn);
      return out;
    },
    steps: () => r.lists.flatMap((l) => l.steps),
  };
  const view = () => ({ state: "ready", grants: { ax: true, screen: true }, lost: null, user: null }) as never;
  const snap = (app: string, image: boolean) => ({
    id: `s${++snaps}`, app, bundleId: "com.example.app", windowId: 1, title: app, display: { id: 1 }, view: { frame: { x: 0, y: 0, w: 400, h: 400 }, px: [400, 400] },
    nodes: [{ ref: 1, role: "AXStaticText", name: `shows ${r.display}`, frame: { x: 0, y: 0, w: 10, h: 10 }, secure: false }], ...(image && r.picture ? { image: PICTURE } : {}),
  });
  const broker = {
    view,
    async agent(call: AgentCall, signal?: AbortSignal): Promise<ActResult> {
      if (call.do === "see") {
        r.sees.push({ image: call.image, behind: call.behind });
        if (r.unseen) return { ok: false, refused: r.unseen.why, message: r.unseen.message ?? "" };
        return { ok: true, snap: snap(call.behind ?? r.front, call.image !== false) } as unknown as ActResult;
      }
      if (call.do === "wait" && r.waits) return { ok: false, refused: r.waits.why, message: r.waits.message ?? "" };
      if (call.do !== "run") return { ok: true };
      const steps = [...new Map(call.steps.map((s) => [s.line, s.text])).entries()];
      r.lists.push({ ...(call.behind ? { behind: call.behind } : {}), ...(call.snap ? { snap: call.snap } : {}), steps: steps.map(([, text]) => text) });
      const done: { line: number; note?: string }[] = [];
      let stop: unknown;
      const cancelled = new Promise<Refused>((resolve) => signal?.addEventListener("abort", () => resolve({ why: "stopped" })));
      for (const [line, text] of steps) {
        const no = await Promise.race([r.does(text), cancelled]);
        if (no) {
          stop = { line, why: { ok: false, refused: no.why, message: no.message ?? "", ...(no.began ? { began: true } : {}) } };
          break;
        }
        const opened = /^app "(.*)"$/.exec(text)?.[1];
        if (opened) r.front = opened;
        done.push({ line, ...(r.unproven.includes(text) ? { note: "sent, nothing changed" } : {}) });
        r.ran.push(text);
      }
      return { ok: true, run: { id: "r", of: steps.length, ms: 1, more: false, left: [], done, snap: snap(call.behind ?? r.front, false), ...(stop ? { stop } : {}) } } as unknown as ActResult;
    },
  };
  const log = (line: string) => void r.logs.push(line);
  const mode = createQuickMode({ broker: { view, status: async () => view() }, mac: () => "Studio", now: () => now });
  const turns = createQuickTurns({
    session: {
      start: () => {},
      ask: (prompt, onText, picture) => new Promise((resolve) => void r.asks.push({ prompt, picture, onText, resolve })),
      interrupt: () => (r.interrupts++, r.asks.at(-1)?.resolve("dropped")),
      stop: async () => r.asks.at(-1)?.resolve("dropped"),
    },
    mode,
    steps: createQuickSteps({ broker, mac: () => "Studio", after }),
    facts: async () => ({ busy: "running tests", sinceMs: 1_000, unanswered: [], lastReply: null, tasks: [], name: null }),
    say: async (_id, text) => (r.said.push(text), true),
    alert: (_id, text) => void r.alerts.push(text),
    past: { keep: (id, item) => void r.kept.push({ id, ...item }), drop: () => {}, reword: () => {} },
    mac: () => "Studio", now: () => now, after, log,
  });
  return r;
}
type Rig = ReturnType<typeof rig>;

/** The mode is on, so typed orders work in the calculator behind his page. */
async function behind(): Promise<Rig> {
  const r = rig();
  await r.call("on", 0, { app: "Calculator" });
  return r;
}
const TYPED = { typed: true } as const;

/** Typing sets the display to `shown`; the keys and Clear always work. */
const typingGives = (r: Rig, shown: string) => (step: string): void => {
  if (step === SUM) r.display = shown;
  if (step === CLEAR) r.display = "0";
  if (step.startsWith("click ") && step !== CLEAR) r.display = "90";
};

test("1: the screen shows the result: it is said from the look, and the order is done", async () => {
  const r = await behind();
  r.does = typingGives(r, "90");
  await r.order("10 x 9 berapa", `${APP}\n${SUM}`, TYPED);
  expect(r.question().prompt).toContain("shows 90");
  expect(r.question().prompt).toContain(ASKED);
  expect(r.question().picture).toBe(PICTURE);
  await r.write("SAY 90.");
  expect(await r.over()).toMatchObject({ kind: "steps", did: [APP, SUM], more: false, said: "90." });
  expect(r.kept).toMatchObject([{ end: "done", said: "90." }]);
});

test("2: the screen shows something else: nothing is told as done, and the order goes on another way", async () => {
  const r = await behind();
  r.does = typingGives(r, "1");
  expect((await r.order("10 x 9 berapa", `${APP}\n${SUM}`, TYPED)).more).toBe(true);
  expect(r.question().prompt).toContain("shows 1\"");
  expect([r.alerts, r.kept, r.said]).toEqual([[], [], []]);
  await r.write(`${CLEAR}\n${NINE}`);
  expect([r.alerts, r.kept]).toEqual([[], []]);
  expect(r.question().prompt).toContain("shows 90");
  await r.write("SAY 90.");
  expect(await r.over()).toMatchObject({ did: [APP, SUM, CLEAR, NINE], said: "90." });
  expect(r.kept).toHaveLength(1);
});

for (const why of ["not-found", "covered", "ambiguous", "disabled", "not-as-typed", "other-app", "away", "changed", "see-first", "bad-input"] as const) {
  test(`3: a step refused as ${why} is told with its reason, the steps after it are not sent, and the order goes on`, async () => {
    const r = rig();
    r.does = (step) => (step === CLEAR ? { why, message: `it is ${why} here` } : undefined);
    r.waits = { why, message: `it is ${why} here` };
    expect((await r.order("hapus lalu 9", `${APP}\n${CLEAR}\n${NINE}`)).kind).toBe("steps");
    if (why === "away") await r.advance(WAITED_MS);
    expect(r.question().prompt).toContain(`\nNot done: ${CLEAR}. Why: it is ${why} here\n${ASKED}`);
    expect(r.ran).toEqual([APP]);
    expect(r.question().prompt).not.toContain(`- ${NINE}`);
    await r.write(NINE);
    expect(r.ran).toEqual([APP, NINE]);
    expect(r.question().prompt).not.toContain("\nNot done:");
    await r.write("DONE");
    expect(await r.over()).toEqual({ kind: "steps", mac: "Studio", did: [APP, NINE], more: false, mode: expect.anything() });
  });
}

test("3: a line that is no step of the Mac is told as well, and the list with it is not sent", async () => {
  const r = rig();
  await r.order("x", APP);
  await r.write(`${NINE}\nscroll sideways please`);
  expect(r.steps()).toEqual([APP]);
  expect(r.question().prompt).toMatch(/\nNot done: scroll sideways please\. Why: \S/);
  await r.write(NINE);
  await r.write("DONE");
  expect((await r.over()).did).toEqual([APP, NINE]);
});

for (const why of ["locked", "busy", "secure", "never", "denied", "permission", "stopped", "helper"] as const) {
  test(`4: a step refused as ${why} ends the order, and the session is not asked for another way`, async () => {
    const r = rig();
    r.does = (step) => (step === CLEAR ? { why } : undefined);
    r.waits = { why };
    await r.order("hapus", `${APP}\n${CLEAR}`);
    if (why === "locked" || why === "busy") await r.advance(WAITED_MS);
    const out = await r.over();
    expect([out.why, out.did, r.asks.length]).toEqual([why, [APP], 1]);
    expect(out.note).toContain(`Not done: ${CLEAR}.`);
  });
}

test("5: a step that failed twice for the same reason is not sent a third time; the manager gets the order with what is done", async () => {
  const r = rig();
  r.does = (step) => (step === CLEAR ? { why: "not-found" } : undefined);
  await r.order("hapus", `${APP}\n${CLEAR}`);
  await r.write(CLEAR);
  await r.write(`${NINE}\n${CLEAR}`);
  expect(r.steps()).toEqual([APP, CLEAR, CLEAR]);
  const out = await r.over();
  expect(out).toMatchObject({ kind: "steps", did: [APP], why: "not-found", about: CLEAR });
  expect(out.note).toContain(`Done: ${APP}. Not done: ${CLEAR}.`);
});

test("6: DONE without any step is a pass: nothing was done", async () => {
  const r = rig();
  expect(await r.order("buka Kalkulator", "DONE")).toMatchObject({ kind: "pass" });
  expect([r.lists, r.asks.length, r.kept]).toEqual([[], 1, []]);
});

test("7: a sentence written with the steps is dropped: the look decides", async () => {
  const r = await behind();
  r.does = typingGives(r, "1");
  await r.order("10 x 9 berapa", `${APP}\n${SUM}\nSAY 90.`, TYPED);
  expect(r.steps()).toEqual([SUM]);
  expect(r.asks).toHaveLength(2);
  await r.write("PASS");
  const out = await r.over();
  expect([out.why, out.said, r.kept]).toEqual(["manager", undefined, []]);
});

test("8: a place while the order works behind brings the program to the front and does nothing else; the next picture's places work", async () => {
  const r = await behind();
  await r.order("9", CLEAR, TYPED);
  await r.write("click 300,200\nclick 310,210");
  expect(r.lists).toEqual([{ behind: "Calculator", steps: [CLEAR] }, { steps: [APP] }]);
  expect(r.question().prompt).toContain(`\nNot done: click 300,200. Why: it was behind; it is in front now, use this picture\n`);
  expect(r.question().picture).toBe(PICTURE);
  const seen = r.question().prompt.match(/snap (\S+)/)![1]!;
  await r.write("drag 300,200 to 400,250");
  expect(r.lists.at(-1)).toEqual({ snap: seen, steps: ["drag 300,200 to 400,250"] });
  await r.write("DONE");
  expect(await r.over()).toMatchObject({ kind: "steps", did: [CLEAR, "drag 300,200 to 400,250"], more: false });
});

test("9: without a picture the question is text only and does not speak of one, and a place fails as such", async () => {
  const r = rig();
  r.picture = false;
  await r.order("9", APP);
  expect(r.question().picture).toBeUndefined();
  expect(r.question().prompt).not.toMatch(/a picture|pixels from/i);
  await r.write("click 300,200");
  expect(r.steps()).toEqual([APP]);
  expect(r.question().prompt).toContain("\nNot done: click 300,200. Why: there was no picture\n");
});

test("10: a question without a whole answer is asked once more with a new look; a second failure breaks off", async () => {
  const r = rig();
  await r.order("9", APP);
  await r.write(NINE, "failed"); // cut off: none of its steps goes out
  expect([r.steps(), r.asks.length]).toEqual([[APP], 3]);
  await r.write("DONE");
  expect((await r.over()).note).toBeUndefined();

  const broken = rig();
  await broken.order("9", APP);
  await broken.write("", "failed");
  await broken.write("", "failed");
  expect(broken.asks).toHaveLength(3);
  expect(await broken.over()).toMatchObject({ why: "broke-off", did: [APP] });
});

test("11: he stops or leaves while the question is out: what the answer says moves nothing", async () => {
  for (const how of ["stop", "leave"] as const) {
    const r = rig();
    await r.order("9", APP);
    const open = r.question();
    await r.call(how);
    open.onText(NINE);
    open.resolve("done");
    await r.advance(60_000);
    expect([how, r.steps(), r.asks.length]).toEqual([how, [APP], 2]);
    expect(r.alerts.join("")).toContain(how === "stop" ? "he stopped it" : "cut off");
  }
});

const UNLOOKED = "the steps were sent, but the result was not looked at, because his next words came.";

test("11: new words while the order only waits for its check end it quietly and start at once; the manager hears that nobody looked", async () => {
  const r = rig();
  r.unproven = [NINE];
  await r.order("buka kalkulator", `${APP}\n${NINE}`);
  const open = r.question();
  const go = r.call("go", 2, { text: "tekan 9" });
  await r.settle();
  expect(r.kept).toMatchObject([{ words: "buka kalkulator", end: "done", unsure: [NINE] }]);
  expect(r.alerts.join("")).toBe(`Voice order on his Mac (Studio), "buka kalkulator": ${UNLOOKED} Done: ${APP}. Sent, not sure it worked: ${NINE}.`);
  expect(await r.over()).toEqual({ kind: "steps", mac: "Studio", did: [APP], unsure: [NINE], more: false, mode: expect.anything() });
  expect(r.question().prompt).toContain("<<<tekan 9>>>");
  open.onText(CLEAR);
  await r.write(NINE);
  await r.advance(60);
  expect((await go).kind).toBe("steps");
  expect(r.steps()).toEqual([APP, NINE, NINE]);
});

test("11: new words that came while the last steps still ran end the order the same way, without a look", async () => {
  const r = rig();
  const held = Promise.withResolvers<void>();
  r.does = (step) => (step === NINE ? held.promise : undefined);
  const first = r.call("go", 1, { text: "tekan 9" });
  await r.settle();
  await r.write(`${APP}\n${NINE}`);
  const next = r.call("go", 2, { text: "hapus" });
  await r.advance(60);
  held.resolve();
  await r.settle();
  expect(r.alerts.join("")).toContain(`${UNLOOKED} Done: ${APP}; ${NINE}.`);
  expect(r.question().prompt).toContain("<<<hapus>>>");
  await r.write("PASS");
  expect([(await first).kind, (await next).kind]).toEqual(["steps", "pass"]);
});

test("11: after LOOK the order has more to do, so new words wait until it has gone on, whenever they come", async () => {
  for (const early of [true, false]) {
    const r = rig();
    const held = Promise.withResolvers<void>();
    r.does = (step) => (early && step === APP ? held.promise : undefined);
    const first = r.call("go", 1, { text: "tekan 9 di kalkulator" });
    await r.settle();
    await r.write(`${APP}\nLOOK`);
    if (!early) await r.advance(60);
    const next = r.call("go", 2, { text: "hapus" });
    await r.advance(60);
    held.resolve();
    await r.settle();
    expect([early, r.interrupts, r.alerts, r.kept]).toEqual([early, 0, [], []]);
    expect(r.question().prompt).toContain("<<<tekan 9 di kalkulator>>>");
    await r.write(NINE);
    expect(r.ran).toEqual([APP, NINE]);
    expect(r.alerts.join("")).toContain(UNLOOKED);
    expect(r.question().prompt).toContain("<<<hapus>>>");
    await r.write("PASS");
    expect([(await first).kind, (await next).kind]).toEqual(["steps", "pass"]);
  }
});

test("a step that stopped on its way is told as one that may have been done", async () => {
  const r = rig();
  r.does = (step) => (step === CLEAR ? { why: "changed", message: "the window changed", began: true } : undefined);
  await r.order("hapus", `${APP}\n${CLEAR}`);
  expect(r.question().prompt).toContain(`\nMay have been done: ${CLEAR}. Why: the window changed\nLook whether it was done before you do it again.\n`);
  expect(r.question().prompt).not.toContain("Not done: ");
  r.does = (step) => (step === NINE ? { why: "covered" } : undefined);
  await r.write(NINE);
  expect(r.question().prompt).toContain(`\nNot done: ${NINE}. Why: `);
  expect(r.question().prompt).not.toContain("May have been done");
});

test("DONE after steps without a window to read ends quietly, and the manager hears that the result was not seen", async () => {
  const r = rig();
  r.unseen = { why: "not-found", message: "It has no window." };
  await r.order("tutup jendelanya", CLEAR);
  await r.write("DONE");
  expect(await r.over()).toEqual({ kind: "steps", mac: "Studio", did: [CLEAR], more: false, mode: expect.anything() });
  expect(r.kept).toMatchObject([{ end: "done" }]);
  expect(r.alerts.join("")).toContain(`the result could not be seen, because no window could be read afterwards. Done: ${CLEAR}.`);
});

test("an order whose result was seen is told as carried out, also when the program is seen to have quit", async () => {
  for (const quit of [false, true]) {
    const r = await behind();
    if (quit) r.does = () => void (r.unseen = { why: "not-found", message: "Calculator is not running." });
    await r.order("tutup kalkulator", CLEAR, TYPED);
    await r.write("DONE");
    await r.over();
    expect([quit, r.alerts.join("")]).toEqual([quit, `Order on his Mac (Studio), "tutup kalkulator": carried out, nothing more to do. Done: ${CLEAR}.`]);
  }
});

test("11: new words wait while a step of the order before failed: that one goes on first", async () => {
  const r = rig();
  r.does = (step) => (step === CLEAR ? { why: "not-found" } : undefined);
  await r.order("hapus", `${APP}\n${CLEAR}`);
  const go = r.call("go", 2, { text: "tekan 9" });
  await r.settle();
  expect([r.interrupts, r.kept]).toEqual([0, []]);
  expect(r.question().prompt).toContain("<<<hapus>>>");
  await r.write(NINE); // the other way: nothing failed any more, so the order is over
  expect(r.question().prompt).toContain("<<<tekan 9>>>");
  await r.write("PASS");
  expect((await go).kind).toBe("pass");
});

test("12: an order that only opens a program is one list, one look and DONE, and nothing is looked at with a picture before its first step", async () => {
  const r = rig();
  let before = -1;
  r.does = () => void (before = r.sees.filter((s) => s.image !== false).length);
  await r.order("buka kalkulator", APP);
  await r.write("DONE");
  expect(await r.over()).toMatchObject({ kind: "steps", did: [APP], more: false });
  expect([before, r.lists.length, r.sees.filter((s) => s.image !== false).length, r.asks.length]).toEqual([0, 1, 1, 2]);
  expect(r.asks[0]!.picture).toBeUndefined();
  expect(r.asks[0]!.prompt).not.toContain(ASKED);
});

test("14: spoken words follow the same loop, and the result is said aloud", async () => {
  const r = rig();
  r.does = typingGives(r, "1");
  await r.order("berapa 10 x 9", `${APP}\n${SUM}`);
  await r.write(`${CLEAR}\n${NINE}`);
  expect(r.said).toEqual([]);
  await r.write("SAY Sembilan puluh.");
  expect(r.said).toEqual(["Sembilan puluh."]);
  expect((await r.over()).did).toEqual([APP, SUM, CLEAR, NINE]);
});

test("the picture reaches the session alone: no answer, alert, kept order or log holds it", async () => {
  const lines = spyOn(console, "error").mockImplementation(() => {});
  try {
    const r = rig();
    r.does = (step) => (step === CLEAR ? { why: "not-found" } : undefined);
    const first = await r.order("hapus", `${APP}\n${CLEAR}`);
    await r.write("PASS");
    const out = await r.over();
    await r.call("untold");
    expect(r.question().picture).toBe(PICTURE);
    expect(r.kept).toHaveLength(1);
    expect(JSON.stringify([first, out, r.alerts, r.kept, r.logs, lines.mock.calls, r.asks.map((a) => a.prompt)])).not.toContain(PICTURE);
  } finally {
    lines.mockRestore();
  }
});
