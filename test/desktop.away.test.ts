import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HelperError } from "../src/desktop/desktop.client.ts";
import type { ActResult, RunView, Step, StepAct } from "../src/desktop/desktop.types.ts";
import { A, B, makeRig, probeOf, type Rig, settle, target, wait, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// The window an agent works in behind is minimised, hidden or on another desktop: the real broker with a fake helper that has one
// window of TextEdit. The numbers are the cases of the brief (task #367).

useTempHome();
const saved = { error: console.error, warn: console.warn };
beforeEach(() => void (console.error = console.warn = () => {}));
afterEach(() => void Object.assign(console, saved));

const APP = "TextEdit", PIN = { pid: 1, windowId: 7 };
const AWAY = `The window of "${APP}" is minimised, hidden or on another desktop. The owner may have put it there: do not bring it to the front.`;
/** What the helper says when it cannot show the window. */
const SAYS = {
  away: () => new HelperError("away", "The window is put away.", undefined, { app: APP }),
  closed: () => new HelperError("changed", "The window is not on the screen any more."),
  ended: () => new HelperError("changed", "The program is not running any more."),
};

/** A fake TextEdit. `cutAt`: the window goes after that many characters in all; `text`: what stands in it. */
function textEdit() {
  const r = makeRig();
  const mac = { is: "here" as "here" | keyof typeof SAYS, text: "", cutAt: [] as number[], clicks: 0 };
  const front = { pid: 1, app: APP, bundleId: "com.apple.TextEdit", title: "Untitled", windowId: 7 };
  const shown = <T>(give: () => T) => () => (mac.is === "here" ? give() : Promise.reject(SAYS[mac.is]()));
  r.rig.probe = probeOf("Text", { app: APP, bundleId: front.bundleId, title: front.title, target: target("Text", { role: "AXTextArea" }) });
  r.rig.on.front = shown(() => ({ front }));
  r.rig.on.settle = shown(() => ({}));
  r.rig.on.probe = shown(() => ({ probe: r.rig.probe }));
  r.rig.on.find = shown(() => ({ snap: { id: "found", nodes: [{ ref: 1, role: "AXTextArea", name: "Text", frame: { x: 0, y: 0, w: 400, h: 200 }, secure: false }] }, bundleId: front.bundleId }));
  r.rig.on.see = shown(() => ({ snap: { id: `snap-${r.rig.count("see")}`, app: APP, bundleId: front.bundleId, windowId: 7, title: front.title, display: {}, nodes: [], view: { frame: { x: 0, y: 0, w: 1200, h: 800 }, px: [600, 400] } } }));
  r.rig.on.act = ({ act }) => {
    if (mac.is !== "here") return Promise.reject(SAYS[mac.is]());
    const a = act as StepAct;
    if (a.verb === "fill") mac.text = "";
    if (a.verb !== "type" && a.verb !== "fill") return mac.clicks++, {};
    let typed = 0;
    for (const ch of a.text) {
      if ([...mac.text].length === mac.cutAt[0]) break;
      mac.text += ch;
      typed++;
    }
    if ([...mac.text].length !== mac.cutAt[0]) return { typed };
    mac.cutAt.shift();
    mac.is = "away";
    return Promise.reject(new HelperError("away", "The window is put away.", typed, { began: true, app: APP }));
  };
  return { r, mac };
}

const act = (line: number, a: StepAct): Step => ({ do: "act", line, text: a.verb, act: a });
const type = (line: number, text: string) => act(line, { verb: "type", text });
const click = (line: number) => act(line, { verb: "click", at: { name: "Text" } });
const run = (r: Rig, steps: Step[]) => r.broker.agent({ agent: A, do: "run", steps, behind: "textedit" });
const goOn = (r: Rig) => r.broker.agent({ agent: A, do: "rest" });
const look = (r: Rig) => r.broker.agent({ agent: A, do: "see", image: false, behind: "textedit" });
const listOf = (got: ActResult): RunView => {
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
};
const text = (got: ActResult) => (got.ok || "held" in got ? "" : got.message);
const LONG = "Selamat pagi 👋🏽, apa kabar?";

/** A list that types, cut after five characters. */
async function cut() {
  const { r, mac } = textEdit();
  mac.cutAt = [5];
  const got = listOf(await run(r, [click(1), type(2, LONG), click(3)]));
  return { r, mac, got };
}

test("case 1: the window goes while a step types: away with the count, and the rest is kept", async () => {
  const { r, mac, got } = await cut();
  expect(got.stop).toMatchObject({ line: 2, why: { refused: "away", typed: 5 } });
  expect(got.stop!.why).not.toHaveProperty("began"); // that would end it with exit 1 and nothing kept
  expect(text(got.stop!.why)).toBe(`${AWAY} 5 characters were typed; the rest of the list types only the others.`);
  expect([got.done.map((d) => d.line), got.left.map((l) => l.line)]).toEqual([[1], [2, 3]]);
  expect(mac.text).toBe("Selam");
});

test("cases 2, 3 and 11: the wait lasts until the window is back, looks once a second at that window only, and nothing is typed twice", async () => {
  const { r, mac } = await cut();
  expect(r.broker.view()).toMatchObject({ state: "paused", away: APP, behind: APP, user: A });
  const from = r.rig.calls.length;
  for (let i = 0; i < 40; i++) {
    await r.rig.advance(250, 250);
    expect(await wait(r)).toMatchObject({ refused: "away", message: expect.stringContaining(AWAY) });
  }
  const asked = r.rig.calls.slice(from);
  expect(asked.length).toBeGreaterThanOrEqual(9);
  expect(asked.length).toBeLessThanOrEqual(10);
  for (const c of asked) expect([c.m, c.fields.behind]).toEqual(["front", PIN]);
  mac.is = "here";
  await r.rig.advance(1_000);
  expect(await wait(r)).toEqual({ ok: true });
  expect(r.broker.view()).toMatchObject({ state: "working", away: null });
  const then = listOf(await goOn(r));
  expect([then.stop, then.done.map((d) => d.line), mac.text, mac.clicks]).toEqual([undefined, [2, 3], LONG, 2]);
});

test("the agent keeps its place while it waits for longer than an idle agent may, and nobody asks the helper once it stops waiting", async () => {
  const { r } = await cut();
  for (let i = 0; i < 400; i++) {
    await r.rig.advance(1_000);
    await wait(r);
  }
  expect(r.broker.view()).toMatchObject({ state: "paused", user: A });
  const asked = r.rig.count("front");
  await r.rig.advance(20 * 60_000, 10_000);
  expect(r.rig.count("front")).toBe(asked);
  expect(r.broker.view()).toMatchObject({ user: null, away: null });
});

test("letting go ends the waiting: the helper is not asked any more", async () => {
  const { r } = await cut();
  await r.broker.agent({ agent: A, do: "release" });
  expect(r.broker.view()).toMatchObject({ state: "ready", away: null });
  const asked = r.rig.count("front");
  await r.rig.advance(5_000);
  expect(await wait(r)).toEqual({ ok: true });
  expect(r.rig.count("front")).toBe(asked);
});

/** What one more look of the wait says. */
const next = async (r: Rig) => (await r.rig.advance(1_000), wait(r));
/** The program does not answer. */
const silent = () => Promise.reject(new HelperError("helper", "The program did not answer in time.", undefined, { answered: true }));

test("case 4: the window is closed, or its program hangs, while the agent waits: five odd looks in a row say nothing yet, the next ends it", async () => {
  for (const [how, says] of [["closed", { refused: "changed", message: `The screen changed. Run \`desktop see --behind "${APP}"\` and choose again.` }], ["hangs", { refused: "helper", message: expect.stringContaining("The program did not answer in time.") }]] as const) {
    const { r, mac } = await cut();
    if (how === "closed") mac.is = "closed";
    else r.rig.on.front = silent;
    for (let i = 0; i < 5; i++) expect([how, i, why(await next(r))]).toEqual([how, i, "away"]);
    expect(r.broker.view().away).toBe(APP);
    expect(await next(r)).toMatchObject(says);
    expect(r.broker.view().away).toBeNull();
    const asked = r.rig.count("front");
    expect(await next(r)).toEqual({ ok: true });
    expect(r.rig.count("front")).toBe(asked);
  }
});

test("a look that says away begins the count of the odd ones again, and the list goes on after them", async () => {
  const { r, mac } = await cut();
  for (const is of ["closed", "closed", "closed", "closed", "away", "closed", "closed", "closed", "closed", "closed"] as const) {
    mac.is = is;
    expect(why(await next(r))).toBe("away");
  }
  mac.is = "here";
  expect(await next(r)).toEqual({ ok: true });
  expect([listOf(await goOn(r)).stop, mac.text, mac.clicks]).toEqual([undefined, LONG, 2]);
});

test("the window is away for longer than a rest is kept: every wait keeps it, and so does the one that ends it", async () => {
  const { r, mac } = await cut();
  for (let i = 0; i < 11 * 60; i++) expect(why(await next(r))).toBe("away");
  mac.is = "here";
  expect(await next(r)).toEqual({ ok: true });
  await r.rig.advance(9 * 60_000, 10_000);
  expect([listOf(await goOn(r)).stop, mac.text]).toEqual([undefined, LONG]);
});

test("without a wait the rest is kept no longer than before", async () => {
  const { r, mac } = await cut();
  mac.is = "here";
  await r.rig.advance(10 * 60_000, 10_000);
  expect(await goOn(r)).toMatchObject({ refused: "see-first" });
});

test("the window goes after the last step: the list is done, and nobody waits", async () => {
  const { r, mac } = textEdit();
  r.rig.on.act = () => ((mac.is = "away"), {});
  const got = listOf(await run(r, [click(1)]));
  expect([got.stop, got.done.length, got.left, got.snap]).toEqual([undefined, 1, [], undefined]);
  expect(r.broker.view()).toMatchObject({ state: "working", away: null });
  expect(await wait(r)).toEqual({ ok: true });

  // The same when the last letters went out as it left.
  const t = textEdit();
  t.mac.cutAt = [4];
  expect(listOf(await run(t.r, [type(1, "Rina")])).stop).toBeUndefined();
  expect(t.r.broker.view().away).toBeNull();
});

test("a late look of an old wait sets nothing: not while the agent works on, and not after it let go", async () => {
  for (const then of ["a new list", "let go"] as const) {
    const { r, mac } = await cut();
    await r.rig.advance(1_000);
    const own = r.rig.on.front!;
    let late!: (e: Error) => void;
    r.rig.on.front = () => new Promise((_, no) => (late = no));
    const old = wait(r);
    await settle();
    mac.is = "here";
    r.rig.on.front = own;
    if (then === "a new list") expect(listOf(await run(r, [click(1)])).stop).toBeUndefined();
    else await r.broker.agent({ agent: A, do: "release" });
    late(SAYS.away());
    expect([then, why(await old)]).toEqual([then, "away"]);
    expect([then, r.broker.view().away]).toEqual([then, null]);
    if (then === "a new list") expect(await wait(r)).toEqual({ ok: true });
  }
});

test("a list that waits for its turn while the one before it loses its window: it finds out anew", async () => {
  const { r, mac } = textEdit();
  let lose!: () => void;
  r.rig.on.act = () => new Promise((_, no) => (lose = () => no(SAYS.away())));
  const first = run(r, [click(1)]);
  await settle();
  const second = run(r, [click(1)]);
  await settle();
  r.rig.on.act = () => ({});
  lose();
  expect(listOf(await first).stop!.why).toMatchObject({ refused: "away" });
  expect([listOf(await second).stop, mac.is, r.broker.view().away]).toEqual([undefined, "here", null]);
});

test("another agent takes over: the window of the first one is forgotten", async () => {
  const { r } = await cut();
  const asB = () => r.broker.agent({ agent: B, do: "wait" });
  expect(why(await asB())).toBe("busy");
  for (let i = 0; i < 600 && r.broker.view().user?.id !== B.id; i++) {
    await r.rig.advance(1_000);
    await asB();
  }
  expect(r.broker.view()).toMatchObject({ user: B, state: "working", away: null });
  await r.broker.agent({ agent: B, do: "release" });
  const asked = r.rig.count("front");
  expect(await wait(r)).toEqual({ ok: true });
  expect(r.rig.count("front")).toBe(asked);
});

test("case 5: the program ends while the agent waits: it is told that it is not running", async () => {
  const { r, mac } = await cut();
  mac.is = "ended";
  await r.rig.advance(1_000);
  expect(await wait(r)).toMatchObject({ refused: "bad-input", message: expect.stringContaining(`"${APP}" is not running.`) });
  expect(r.broker.view().away).toBeNull();
});

test("case 6: Stop or Esc while the agent waits, also during a look: stopped, and nothing starts by itself", async () => {
  for (const how of ["page", "esc", "during a look"] as const) {
    const { r, mac } = await cut();
    await r.rig.advance(1_000);
    let answer: Promise<ActResult> | null = null;
    if (how === "during a look") {
      r.rig.on.front = () => new Promise(() => {});
      answer = wait(r);
      await settle();
    }
    if (how === "page") void r.broker.stop();
    else r.rig.emit({ ev: "stop" });
    await settle();
    expect([how, why(await (answer ?? wait(r)))]).toEqual([how, "stopped"]);
    const acts = r.rig.count("act");
    mac.is = "here";
    await r.rig.advance(10_000);
    expect([how, r.rig.count("act"), mac.text, r.broker.view().away]).toEqual([how, acts, "Selam", null]);
  }
});

test("case 7: put away twice in one list: it waits both times and every step goes once", async () => {
  const { r, mac } = textEdit();
  mac.cutAt = [5, 9];
  let got = listOf(await run(r, [click(1), type(2, LONG), click(3)]));
  for (const typed of [5, 4]) {
    expect(got.stop!.why).toMatchObject({ refused: "away", typed });
    await r.rig.advance(1_000);
    expect(why(await wait(r))).toBe("away");
    mac.is = "here";
    await r.rig.advance(1_000);
    expect(await wait(r)).toEqual({ ok: true });
    got = listOf(await goOn(r));
  }
  expect([got.stop, mac.text, mac.clicks]).toEqual([undefined, LONG, 2]);
});

test("a press refused as changed because the window just went is told as away, and is kept", async () => {
  const { r, mac } = textEdit();
  const own = r.rig.on.act!;
  r.rig.on.act = () => ((mac.is = "away"), Promise.reject(SAYS.closed()));
  const got = listOf(await run(r, [click(1), click(2)]));
  expect([why(got.stop!.why as ActResult), got.left.length]).toEqual(["away", 2]);
  mac.is = "here";
  r.rig.on.act = own;
  expect([listOf(await goOn(r)).stop, mac.clicks]).toEqual([undefined, 2]);
});

test("a step typed to its end before the window went is done, and a cut fill is filled anew", async () => {
  const { r, mac } = textEdit();
  mac.cutAt = [4];
  const got = listOf(await run(r, [type(1, "Rina"), click(2)]));
  expect([got.done.map((d) => d.line), got.left.map((l) => l.line), why(got.stop!.why as ActResult)]).toEqual([[1], [2], "away"]);

  const f = textEdit();
  f.mac.cutAt = [2];
  expect(listOf(await run(f.r, [act(1, { verb: "fill", at: { name: "Text" }, text: "Rina" })])).stop!.why).toMatchObject({ refused: "away" });
  f.mac.is = "here";
  expect(listOf(await goOn(f.r)).stop).toBeUndefined();
  expect(f.mac.text).toBe("Rina");
});

test("the window goes during a key repeat: the presses are told and the step is not repeated from its start", async () => {
  const { r, mac } = textEdit();
  r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 });
  r.rig.on.act = () => ((mac.is = "away"), Promise.reject(new HelperError("away", "The window is put away.", 7, { began: true, app: APP })));
  const got = listOf(await run(r, [act(1, { verb: "key", keys: "down", times: 20 }), click(2)]));
  expect(got.stop!.why).toMatchObject({ refused: "away", presses: 7, began: true });
  expect(got.stop!.why).not.toHaveProperty("typed");
  expect(r.rig.count("act")).toBe(1);
});

test("case 8: the owner's hand in the window right after it is back: paused with today's words, then it goes on", async () => {
  const { r, mac } = await cut();
  mac.is = "here";
  r.rig.on.front = () => Promise.reject(new HelperError("paused", "The owner has the mouse."));
  await r.rig.advance(1_000);
  expect(why(await wait(r))).toBe("paused");
  expect(r.broker.view()).toMatchObject({ state: "paused", away: null });
  mac.is = "away"; // and he puts it away again: that is not forgotten
  r.rig.on.front = () => Promise.reject(SAYS.away());
  await r.rig.advance(6_000);
  expect(why(await wait(r))).toBe("away");
});

test("case 9: a look for a program with nothing but windows put away: away, and the wait asks by its name", async () => {
  const { r, mac } = textEdit();
  mac.is = "away";
  expect(await look(r)).toMatchObject({ refused: "away", message: expect.stringContaining(AWAY) });
  await r.rig.advance(1_000);
  expect(why(await wait(r))).toBe("away");
  expect(r.rig.last("front")).toMatchObject({ behind: "textedit" });
  mac.is = "here";
  await r.rig.advance(1_000);
  expect(await wait(r)).toEqual({ ok: true });
  expect((await look(r)).ok).toBe(true);
});

describe("the wait asks by name, for no window was found yet", () => {
  // What the helper really says, in the order of its source: a sentence that changes there fails these tests.
  const source = readFileSync(join(import.meta.dir, "../native/desktop/Behind.swift"), "utf8");
  const windowOf = source.slice(source.indexOf("func windowOf("), source.indexOf("// MARK: a window that is put away"));
  const said = [...windowOf.matchAll(/throw bad\("((?:\\.|[^"\\])*)"\)/g)].map((m) => m[1]!.replace("\\(shown)", "textedit").replaceAll('\\"', '"'));
  const [ENDED, NO_WINDOW, TWICE] = said as [string, string, string];

  /** A look that found the program put away; then the wait's looks answer these, one each. */
  async function byName(...looks: ("away" | "ok" | string)[]) {
    const { r, mac } = textEdit();
    mac.is = "away";
    expect(why(await look(r))).toBe("away");
    const got: ActResult[] = [];
    for (const says of looks) {
      mac.is = says === "ok" ? "here" : "away";
      if (says !== "ok" && says !== "away") r.rig.on.front = () => Promise.reject(new HelperError("bad-input", says));
      else r.rig.on.front = () => (says === "ok" ? { front: { pid: 1, app: APP, bundleId: "com.apple.TextEdit", title: "Untitled", windowId: 7 } } : Promise.reject(SAYS.away()));
      got.push(await next(r));
      expect(r.rig.last("front")).toMatchObject({ behind: "textedit" });
    }
    return { got, says: got.map(why), entry: r.broker.view().away };
  }

  test("the helper's three sentences are the ones meant here", () => {
    expect(said).toEqual(['"textedit" is not running.', '"textedit" has no window on the screen.', 'More than one "textedit" is running.']);
  });

  test("a window drawn before its program tells of it: the wait goes on, then it is back", async () => {
    expect(await byName("away", NO_WINDOW, "ok")).toMatchObject({ says: ["away", "away", "ok"], entry: null });
  });

  test("no window six times in a row: the sixth says so and ends the wait", async () => {
    const { got, says, entry } = await byName(...Array<string>(6).fill(NO_WINDOW));
    expect([says, entry]).toEqual([[...Array(5).fill("away"), "bad-input"], null]);
    expect(text(got[5]!)).toContain(NO_WINDOW);
  });

  test("not running, or running twice: the wait ends at once", async () => {
    for (const sentence of [ENDED, TWICE]) {
      const { got, says, entry } = await byName(sentence);
      expect([says, entry]).toEqual([["bad-input"], null]);
      expect(text(got[0]!)).toContain(sentence);
    }
  });

  test("away in between begins the count again", async () => {
    const five = Array<string>(5).fill(NO_WINDOW);
    expect(await byName(...five.slice(2), "away", ...five)).toMatchObject({ says: Array(9).fill("away"), entry: APP });
  });

  test("a pinned window does not get this patience", async () => {
    const { r } = await cut();
    r.rig.on.front = () => Promise.reject(new HelperError("bad-input", NO_WINDOW));
    expect([why(await next(r)), r.broker.view().away]).toEqual(["bad-input", null]);
  });
});

test("the Mac locks while the agent waits: the rest is gone, so after it nothing is waited for", async () => {
  const { r } = await cut();
  expect(why(await next(r))).toBe("away");
  r.rig.emit({ ev: "screen", locked: true });
  expect(why(await next(r))).toBe("locked");
  const asked = r.rig.count("front");
  r.rig.emit({ ev: "screen", locked: false });
  expect(await next(r)).toEqual({ ok: true });
  expect([r.rig.count("front"), r.broker.view().away]).toEqual([asked, null]);
});

test("a look on its way when the Mac locks brings nothing back: not the wait's, not the agent's own, not a step's", async () => {
  for (const which of ["wait", "see", "step"] as const) {
    const { r } = which === "wait" ? await cut() : textEdit();
    await r.rig.advance(1_000);
    let late!: (e: Error) => void;
    r.rig.on[which === "step" ? "act" : "front"] = () => new Promise((_, no) => (late = no));
    const going = which === "wait" ? wait(r) : which === "see" ? look(r) : run(r, [click(1)]);
    await settle();
    r.rig.emit({ ev: "screen", locked: true });
    r.rig.emit({ ev: "screen", locked: false });
    late(SAYS.away());
    await going;
    const asked = r.rig.count("front");
    expect([which, await next(r), r.broker.view().away, r.rig.count("front") - asked]).toEqual([which, { ok: true }, null, 0]);
  }
});

/** A list in front that stopped at its second step, which is kept. */
async function frontRest() {
  const { r, mac } = textEdit();
  const act = r.rig.on.act!;
  r.rig.on.act = (f) => (mac.clicks ? Promise.reject(new HelperError("not-found", "It is not there.")) : act(f));
  const got = listOf(await r.broker.agent({ agent: A, do: "run", steps: [click(1), click(2), type(3, "Rina")] }));
  expect([got.done.length, got.stop!.line, got.left.length]).toEqual([1, 2, 2]);
  r.rig.on.act = act;
  return { r, mac };
}

test("a rest in front is kept, and a look behind finds its window away: the wait is for that window, then the rest goes on in front", async () => {
  const { r, mac } = await frontRest();
  mac.is = "away";
  expect(why(await look(r))).toBe("away");
  for (let i = 0; i < 11 * 60; i++) expect(why(await next(r))).toBe("away");
  mac.is = "here";
  expect(await next(r)).toEqual({ ok: true });
  const from = r.rig.calls.length, then = listOf(await goOn(r));
  expect([then.stop, then.done.map((d) => d.line), then.behind, mac.clicks, mac.text]).toEqual([undefined, [2, 3], undefined, 2, "Rina"]);
  for (const c of r.rig.calls.slice(from)) expect(c.fields).not.toHaveProperty("behind");
});

test("a rest in front and no window away: the wait asks for none, and his hand still holds it", async () => {
  const { r } = await frontRest();
  const asked = r.rig.count("front");
  expect(await next(r)).toEqual({ ok: true });
  expect((await look(r)).ok).toBe(true); // a look behind that went well changes nothing
  const seen = r.rig.count("front");
  r.rig.emit({ ev: "owner" });
  expect(why(await wait(r))).toBe("paused");
  expect([seen - asked, r.rig.count("front")]).toEqual([1, seen]);
});

test("case 10: the pinned window is away and another one of the program is drawn: nothing goes to the other one", async () => {
  const { r, mac } = await cut();
  const other = { pid: 1, app: APP, bundleId: "com.apple.TextEdit", title: "Other", windowId: 8 };
  // As the helper: the pin is away, the bare name finds the drawn one.
  r.rig.on.front = ({ behind }) => (typeof behind === "string" ? { front: other } : Promise.reject(SAYS.away()));
  await r.rig.advance(1_000);
  const from = r.rig.calls.length;
  expect(why(await wait(r))).toBe("away");
  expect(listOf(await goOn(r)).stop!.why).toMatchObject({ refused: "away" });
  for (const c of r.rig.calls.slice(from)) expect([c.m, c.fields.behind]).toEqual([c.m, PIN]);
  expect(mac.text).toBe("Selam");
});

test("case 12: a helper that knows no away: the list ends as before, and the wait asks it nothing", async () => {
  const { r, mac } = textEdit();
  mac.is = "here";
  r.rig.on.act = () => ((mac.is = "closed"), Promise.reject(SAYS.closed()));
  const going = run(r, [click(1), click(2)]);
  await r.rig.advance(5_000, 100); // a list that ends with `changed` looks again until the window is quiet
  expect(listOf(await going).stop!.why).toMatchObject({ refused: "changed" });
  expect(r.broker.view()).toMatchObject({ away: null });
  const asked = r.rig.count("front");
  await r.rig.advance(1_000);
  expect(await wait(r)).toEqual({ ok: true });
  expect(r.rig.count("front")).toBe(asked);
});
