import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { orderStrokes } from "../src/desktop/desktop.order.ts";
import { pathToStrokes } from "../src/desktop/desktop.path.ts";
import type { ActResult, Point, Probe, RunView, Snap, Step } from "../src/desktop/desktop.types.ts";
import { A, B, makeRig, NEVER, probeOf, type Rig, see, settle, target, VIEW, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// `draw`: one drawing is judged once and goes out in parts of about 5 s. The canvas is 400 x 200 points.

useTempHome();
const saved = { error: console.error, warn: console.warn };
beforeEach(() => void (console.error = console.warn = () => {}));
afterEach(() => void Object.assign(console, saved));

type Strokes = [number, number][][];
type Draw = Extract<Step, { do: "draw" }>;
const draw = (path: string, more: Partial<Draw> = { in: { name: "Canvas" } }): Step => ({ line: 1, text: "draw", do: "draw", path, ...more });
/** Lines across the whole canvas, each 368 points long: 31 steps of at most 12, so 36 points with the repeats of both ends, and 36 * 10 + 200 ms. */
const across = (n: number) => Array.from({ length: n }, (_, i) => `M0 ${(i * 40) / n}H100`).join("");
/** The same without lifting the pen: 31 steps each and 2 repeats at a corner, so 33n + 3 points. */
const zigzag = (n: number) => `M0 0${Array.from({ length: n }, (_, i) => `L${i % 2 ? 0 : 100} ${((i + 1) * 40) / n}`).join("")}`;
const TWELVE_S = across(21);
/** What goes to the helper: the lines of `across` lie closer than a drag may take hold, so their order changes. */
const whole = (path: string): Strokes => {
  const r = pathToStrokes(path, { box: [0, 0, 400, 200], margin: 0.04, flat: 0.1, gap: 4 });
  if (!r.ok) throw new Error(r.error);
  return orderStrokes(r.strokes, 16);
};

/** A canvas that is not in a protected app, unless `over` says so. */
function canvas(over: Partial<Probe> = {}): Rig {
  const r = makeRig();
  r.rig.probe = probeOf("Canvas", { target: target("Canvas", { role: "AXImage" }), ...over });
  return r;
}
const list = (r: Rig, steps: Step[], snap?: string) => r.broker.agent({ agent: A, do: "run", steps, ...(snap ? { snap } : {}) });
const goOn = (r: Rig) => r.broker.agent({ agent: A, do: "rest" });
function runOf(got: ActResult): RunView {
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const reason = (v: RunView) => (v.stop ? why(v.stop.why) : null);
const sent = (r: Rig) => r.rig.calls.filter((c) => c.m === "act").map((c) => c.fields as { act: { strokes: Strokes; at?: Point }; expect: string; gapMs: number });
const drawn = (r: Rig) => r.rig.audits.filter((a) => a.verb === "draw").map((a) => [a.decision, a.note]);

test("a drawing of 12 s goes out in parts: all its points in order, each part probed, one audit line", async () => {
  const r = canvas();
  let n = 0;
  r.rig.on.probe = () => ({ probe: { ...r.rig.probe, hash: `h${++n}` } }); // the canvas looks different after each part
  expect(runOf(await list(r, [draw(TWELVE_S)])).stop).toBeUndefined();
  const parts = sent(r);
  expect(parts.length).toBeGreaterThanOrEqual(3);
  expect(parts.flatMap((p) => p.act.strokes)).toEqual(whole(TWELVE_S));
  for (const p of parts) expect(p.act.strokes.reduce((ms, s) => ms + s.length * 10 + 200, 0)).toBeLessThanOrEqual(5_000);
  expect(parts.map((p) => p.expect)).toEqual(parts.map((_, i) => `h${i + 1}`));
  expect(drawn(r)).toEqual([["allow", undefined]]);
});

test("a drawing with a stroke as small as a press is looked at once, whatever it changes on the canvas itself", async () => {
  for (const [said, end] of [["Oval 12", undefined], ["All changes saved just now", undefined], ["Delete all files?", "changed"]] as const) {
    const r = canvas({ app: "New", bundleId: "com.example.new", target: target("", { role: "AXGroup" }) });
    r.rig.second.word = "none";
    let n = 0;
    r.rig.on.probe = ({ view }) => {
      const parts = sent(r).length, after = parts ? { title: "Untitled — Edited", target: target("", { role: "AXGroup", context: [said] }) } : {};
      return { probe: { ...r.rig.probe, ...after, hash: parts ? `h${++n}` : "h", ...(view ? { view: VIEW } : {}) } };
    };
    const got = runOf(await list(r, [{ ...draw(`${TWELVE_S}M50 20h1`), claim: { leads: "none", what: "draws lines and a dot" } } as Step]));
    expect([said, reason(got) ?? undefined, r.rig.second.asked.length]).toEqual([said, end, 1]);
    expect(sent(r).length > 2).toBe(!end);
  }
});

test("in a protected app a dot takes no question from the long stroke next to it", async () => {
  for (const [path, end] of [["M0 0H100", "held"], ["M0 0H100M50 20h1", "held"], ["M10 10h1M50 20h1", undefined]] as const) {
    const r = canvas({ app: "Terminal", bundleId: "com.apple.terminal", target: target("", { role: "AXGroup" }) });
    r.rig.second.word = "none";
    const got = runOf(await list(r, [{ ...draw(path), claim: { leads: "none", what: "draws there" } } as Step]));
    expect([path, reason(got) ?? undefined, sent(r).length, r.rig.second.asked.length]).toEqual([path, end, end ? 0 : 1, end ? 0 : 1]);
  }
});

test("Stop during part 2: no part 3, the drawing had begun, no rest", async () => {
  const r = canvas();
  r.rig.on.act = () => (sent(r).length === 2 ? (r.broker.stop(), NEVER) : {});
  const got = runOf(await list(r, [draw(TWELVE_S)]));
  expect(got.stop!.why).toMatchObject({ refused: "stopped", began: true });
  expect(sent(r)).toHaveLength(2);
  expect(drawn(r)).toEqual([["allow", "stopped"]]);
  await r.broker.allow(true);
  await see(r);
  expect(why(await goOn(r))).toBe("see-first");
  expect(sent(r)).toHaveLength(2);
});

/** An action stays on its way until it is cancelled, as with the real helper. */
function endless(r: Rig) {
  let end = () => {};
  r.rig.on.act = () => new Promise((_, reject) => (end = () => reject(new HelperError("helper", "The action was ended.", undefined, { began: true }))));
  r.rig.on.cancel = () => (end(), {});
}

test("a release during a drawing: one cancel, no part 2, and the next agent can start at once", async () => {
  const r = canvas();
  endless(r);
  const going = list(r, [draw(TWELVE_S)]);
  await settle();
  // Another agent's release and a killed command that only waits its turn end nothing.
  await r.broker.agent({ agent: B, do: "release" });
  const other = new AbortController();
  const queued = r.broker.agent({ agent: A, do: "see", image: false }, other.signal);
  await settle();
  other.abort();
  await settle();
  expect(r.rig.count("cancel")).toBe(0);
  await r.broker.agent({ agent: A, do: "release" });
  await see(r, B);
  expect(runOf(await going).stop!.why).toMatchObject({ began: true });
  await queued;
  expect([r.rig.count("cancel"), sent(r).length]).toEqual([1, 1]);
  expect(r.broker.view().user).toEqual(B);
});

test("a release with nothing on its way sends no cancel, nor does a drawing that ends by itself", async () => {
  const r = canvas();
  expect(runOf(await list(r, [draw(TWELVE_S)])).stop).toBeUndefined();
  await r.broker.agent({ agent: A, do: "release" });
  expect(r.rig.count("cancel")).toBe(0);
});

test("the command dies during a drawing, or during a single drag: one cancel, nothing more is drawn", async () => {
  const drag = async (r: Rig, signal: AbortSignal) => r.broker.agent({ agent: A, do: "act", act: { verb: "drag", snap: await see(r), at: { ref: 1 }, to: { ref: 2 } } }, signal);
  const drawing = (r: Rig, signal: AbortSignal) => r.broker.agent({ agent: A, do: "run", steps: [draw(TWELVE_S)] }, signal);
  for (const start of [drag, drawing]) {
    const r = canvas({ to: target("Shelf", { role: "AXImage" }) });
    endless(r);
    const gone = new AbortController();
    const going = start(r, gone.signal);
    await settle();
    expect(sent(r)).toHaveLength(1);
    gone.abort();
    await going;
    await r.rig.advance(2_000);
    expect([r.rig.count("cancel"), sent(r).length]).toEqual([1, 1]);
  }
});

test("in a protected app: one question for the whole drawing; after Yes all parts go", async () => {
  const r = canvas({ app: "Terminal", bundleId: "com.apple.terminal" });
  expect(reason(runOf(await list(r, [draw(TWELVE_S)])))).toBe("held");
  expect(sent(r)).toEqual([]);
  r.broker.answer(r.broker.view().ask!.id, true);
  const got = runOf(await goOn(r));
  expect(got.stop).toBeUndefined();
  expect(sent(r).flatMap((p) => p.act.strokes)).toEqual(whole(TWELVE_S));
  expect(drawn(r)).toEqual([["ask", expect.any(String)], ["allow", undefined]]);
});

test("a Yes for one drawing is not one for another", async () => {
  const r = canvas({ app: "Terminal", bundleId: "com.apple.terminal" });
  await list(r, [draw(TWELVE_S)]);
  r.broker.answer(r.broker.view().ask!.id, true);
  // The same first part, another end.
  expect(reason(runOf(await list(r, [draw(`${TWELVE_S}M0 0V40`)])))).toBe("held");
  expect(sent(r)).toEqual([]);
});

test("another element or program at the place before part 2: changed, no part 2, no rest", async () => {
  for (const other of [{ spot: "s-other" }, { pid: 2 }]) {
    const r = canvas({ app: "Terminal", bundleId: "com.apple.terminal" });
    await list(r, [draw(TWELVE_S)]);
    r.broker.answer(r.broker.view().ask!.id, true);
    const probe = r.rig.probe;
    r.rig.on.probe = () => ({ probe: sent(r).length ? { ...probe, ...other } : probe });
    const got = runOf(await goOn(r));
    expect(got.stop!.why).toMatchObject({ refused: "pid" in other ? "other-app" : "changed", began: true });
    expect(sent(r)).toHaveLength(1);
    expect(why(await goOn(r))).toBe("see-first");
  }
});

test("over a limit: bad-input with the numbers, nothing sent", async () => {
  const cases: [string, RegExp][] = [
    [across(110), /has 3960 points in 110 lines and takes 62 s; at most 60 s/], // 110 * 560 ms
    // The most that fits at all, 400 lines of 50 points: one across, and 12 steps back. 200 s for the points, 80 s for the lines.
    [across(400).replaceAll("H100", "H100H61.5"), /has 20000 points in 400 lines and takes 280 s; at most 60 s/],
    [across(400).replaceAll("H100", "H100H0"), /needs 27,600 points; at most 20,000/], // 69 a line
    [zigzag(175), /One line of this drawing takes 58 s; at most 57 s/], // 5778 points and one line: 57,980 ms
    ["M0 0L", /./],
  ];
  for (const [path, text] of cases) {
    const r = canvas();
    expect(runOf(await list(r, [draw(path)])).stop!.why).toMatchObject({ refused: "bad-input", message: expect.stringMatching(text) });
    expect([r.rig.count("act"), r.rig.count("probe")]).toEqual([0, 0]);
  }
});

test("the helper gives up on a part before the dashboard does, by the same formula", async () => {
  const swift = readFileSync(join(import.meta.dir, "../native/desktop/Draw.swift"), "utf8");
  const constant = (name: string) => Number(new RegExp(`\\b${name} = ([\\d_]+)`).exec(swift)![1]!.replaceAll("_", ""));
  const [point, line, rest, most] = ["pointExtraMs", "lineMs", "restMs", "drawingMaxMs"].map(constant) as [number, number, number, number];
  // One line; parts of 8 lines; the longest line there may be, of 5679 points.
  for (const [path, first] of [["M0 0H100", 9_000], [TWELVE_S, 8 * (36 * 15 + 300) + 4_000], [zigzag(172), 5679 * 15 + 300 + 4_000]] as const) {
    const r = canvas();
    expect(runOf(await list(r, [draw(path)])).stop).toBeUndefined();
    const parts = r.rig.calls.filter((c) => c.m === "act");
    expect(parts[0]!.timeoutMs).toBe(first);
    for (const { fields, timeoutMs } of parts) {
      const { act, gapMs } = fields as { act: { strokes: Strokes }; gapMs: number };
      const helper = Math.min(most, act.strokes.flat().length * (gapMs + point) + act.strokes.length * line + rest);
      expect(timeoutMs).toBe(Math.max(9_000, helper + 1_000));
    }
  }
});

test("on the picture of a look: pixels stay pixels, with an element number the points count from its corner", async () => {
  const r = canvas();
  const snap = await see(r);
  await list(r, [draw("M0 0H100", { box: [10, 20, 100, 50] })], snap);
  expect(sent(r)[0]!.act).not.toHaveProperty("at");
  const xs = [...new Set(sent(r)[0]!.act.strokes[0]!.map(([x]) => x))]; // a line rests on its first point
  // 100 pixels are 200 points here, so a straight step of at most 12 points is 6 pixels: the 92 inside the margin take 16.
  expect(Math.min(...xs)).toBeGreaterThanOrEqual(10);
  expect(Math.max(...xs)).toBeLessThanOrEqual(110);
  expect(xs[1]! - xs[0]!).toBeCloseTo(92 / 16);
  await list(r, [draw("M0 0H100", { in: { ref: 1 } })], await see(r));
  expect(sent(r)[1]!.act).toMatchObject({ at: { ref: 1 }, strokes: whole("M0 0H100") });
});

test("a look without `view`, as an older helper gives: a drawing in pixels and a part of the picture are see-first", async () => {
  const r = canvas();
  r.rig.on.see = () => ({ snap: { id: "old", app: "Mail", bundleId: "com.apple.mail", windowId: 1, title: "", nodes: [], image: "cGlj" } as unknown as Snap });
  const snap = await see(r);
  expect(reason(runOf(await list(r, [draw("M0 0H100", { box: [10, 20, 100, 50] })], snap)))).toBe("see-first");
  await see(r);
  expect(why(await r.broker.agent({ agent: A, do: "see", image: false, area: { snap, px: [0, 0, 10, 10] } }))).toBe("see-first");
  expect([r.rig.count("act"), r.rig.count("probe")]).toEqual([0, 0]);
});
