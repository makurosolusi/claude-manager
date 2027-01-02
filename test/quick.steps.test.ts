import { afterEach, beforeEach, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import type { Agent, AgentCall, Named } from "../src/desktop/desktop.types.ts";
import { createQuickSteps, QUICK_AGENT, type QuickOrderHow, type QuickRound, type QuickStepsDeps } from "../src/server/quick.steps.ts";
import { A, B, desk, makeRig, MIN, NEVER, probeOf, type Rig, see, settle, type Win } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// Spoken step lines on the real broker with a fake helper and clock. The numbers are the cases of the brief (task #504).

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

/** Every name is on the screen; the probe of a place found by name is that name's. */
function onScreen(r: Rig) {
  const names: string[] = [];
  r.rig.on.find = ({ named }) => {
    const { name } = named as Named;
    if (!names.includes(name)) names.push(name);
    const ref = 100 + names.indexOf(name);
    return { snap: { id: `find-${r.rig.count("find")}`, nodes: [{ ref, role: "AXButton", name, frame: { x: 0, y: 0, w: 400, h: 200 }, secure: false }] }, bundleId: "com.apple.mail" };
  };
  r.rig.on.probe = ({ act }) => {
    const { at } = act as { at?: { ref?: number } };
    return { probe: at?.ref !== undefined && at.ref >= 100 ? probeOf(names[at.ref - 100]!) : r.rig.probe };
  };
}

/** The quick steps on the rig's broker, with every call to it written down. */
function quick(r: Rig = makeRig(), over: Partial<QuickStepsDeps["broker"]> = {}) {
  onScreen(r);
  const calls: AgentCall[] = [];
  const steps = createQuickSteps({
    broker: {
      view: r.broker.view,
      agent: (call, signal) => (calls.push(call), r.broker.agent(call, signal)),
      ...over,
    },
    mac: () => "Studio",
    after: r.deps.after,
  });
  const sent = (what: AgentCall["do"]) => calls.filter((c) => c.do === what);
  const lists = () => calls.flatMap((c) => (c.do === "run" ? [c.steps.map((s) => s.text)] : []));
  /** The clock runs until the promise has settled. */
  const run = async <T>(p: Promise<T>, ms = 6_000): Promise<T> => {
    await r.rig.advance(ms, 250);
    return p;
  };
  return { r, calls, steps, sent, lists, run };
}

const pressed = (r: Rig) => r.rig.count("act");
const free = (r: Rig) => expect(r.broker.view()).toMatchObject({ state: "ready", user: null });
const empty: QuickRound = { did: [], unsure: [], left: [], failed: null, why: null, who: null, screen: null };

test("1: the first line is sent at once, as a list of one", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('app "Notes"');
  expect(q.lists()).toEqual([['app "Notes"']]);
  await q.run(order.end());
});

test("2: lines that come while the first runs go together as one next list", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "One"');
  order.add('click "Two"');
  order.add('click "Three"');
  order.add('click "Four"');
  const round = await q.run(order.rest());
  expect(q.lists()).toEqual([['click "One"'], ['click "Two"', 'click "Three"', 'click "Four"']]);
  expect(round).toMatchObject({ did: ['click "One"', 'click "Two"', 'click "Three"', 'click "Four"'], unsure: [], left: [], why: null });
  expect(round.screen).toMatchObject({ mac: "Studio", text: expect.stringContaining("Inbox") });
  expect(pressed(q.r)).toBe(4);
  expect(q.sent("release")).toHaveLength(0);
  await q.run(order.end());
});

for (const bad of ['read "x"', "click 5,5", "clear", "clear everything"]) {
  test(`3: ${bad} is a bad line: its list is not sent, later lines are left too`, async () => {
    const q = quick();
    const order = q.steps.order();
    order.add('click "One"');
    order.add('click "Two"');
    order.add(bad);
    await q.run(Promise.resolve());
    order.add('click "Three"');
    const round = await q.run(order.end());
    expect(q.lists()).toEqual([['click "One"']]);
    expect(round).toMatchObject({ did: ['click "One"'], left: ['click "Two"', bad, 'click "Three"'], failed: bad, why: "bad-line" });
    expect(q.sent("release")).toHaveLength(1);
    free(q.r);
  });
}

test("4: a held step goes on after the owner's Yes, and all of it is done", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "Send"\nclick "Close"');
  const round = order.rest();
  await q.run(Promise.resolve());
  expect(q.r.broker.view().state).toBe("asking");
  q.r.broker.answer(q.r.broker.view().ask!.id, true);
  expect(await q.run(round)).toMatchObject({ did: ['click "Send"', 'click "Close"'], left: [], failed: null, why: null });
  expect(q.sent("rest")).toHaveLength(1);
  await q.run(order.end());
  free(q.r);
});

test("4: after No the order ends as denied and the rest is left", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "Name"\nclick "Send"\nclick "Close"');
  const round = order.end();
  await q.run(Promise.resolve());
  q.r.broker.answer(q.r.broker.view().ask!.id, false);
  expect(await q.run(round)).toMatchObject({ did: ['click "Name"'], left: ['click "Send"', 'click "Close"'], failed: 'click "Send"', why: "denied" });
  expect(pressed(q.r)).toBe(1);
  expect(q.sent("release")).toHaveLength(1);
  free(q.r);
});

test("a question nobody answers ends the order after two minutes, and the question goes", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "Send"');
  const round = order.end();
  await q.r.rig.advance(3 * MIN, 500);
  expect(await round).toMatchObject({ did: [], left: ['click "Send"'], why: "asking" });
  expect(q.r.broker.view().ask).toBeNull();
  free(q.r);
});

test("5: cancel during a click that never answers: that step is unsure, the later ones left", async () => {
  const q = quick();
  q.r.rig.on.act = () => NEVER;
  const order = q.steps.order();
  order.add('click "One"');
  order.add('click "Two"');
  const waiting = order.rest();
  await settle();
  const first = await order.cancel();
  expect(first).toMatchObject({ did: [], unsure: ['click "One"'], left: ['click "Two"'], why: "cancelled" });
  expect(await waiting).toEqual(first);
  free(q.r);
  expect(await order.cancel()).toEqual(first);
  order.add('click "Three"');
  expect(q.lists()).toHaveLength(1);
  expect(q.sent("release")).toHaveLength(1);
});

test("5: cancel during a held step closes the question and frees the Mac", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "Send"');
  const waiting = order.end();
  await q.run(Promise.resolve(), 3_000);
  expect(await order.cancel()).toMatchObject({ left: ['click "Send"'], why: "cancelled" });
  expect(await waiting).toMatchObject({ why: "cancelled" });
  expect(q.r.broker.view().ask).toBeNull();
  expect(q.sent("release")).toHaveLength(1);
  free(q.r);
});

test("5: cancel before any line sends nothing", async () => {
  const q = quick();
  const order = q.steps.order();
  expect(await order.cancel()).toEqual({ ...empty, why: "cancelled" });
  order.add('click "One"');
  expect(q.calls).toHaveLength(0);
});

test("6: while another agent works nothing is sent, and its name is told", async () => {
  const q = quick();
  await see(q.r, A);
  const order = q.steps.order();
  order.add('click "One"');
  expect(await order.end()).toEqual({ ...empty, left: ['click "One"'], why: "busy", who: "Alpha" });
  expect(q.calls).toHaveLength(0);
  expect(await q.steps.look()).toBeNull();
  expect(q.calls).toHaveLength(0);
});

test("a Mac that is off or stopped gets nothing; a missing permission is the broker's refusal", async () => {
  for (const [prepare, why, sends] of [
    [(r: Rig) => void (r.rig.config = { ...r.rig.config, enabled: false }), "off", 0],
    [(r: Rig) => void (r.rig.stoppedFile = true), "stopped", 0],
    [(r: Rig) => void (r.rig.grants = { ax: false, screen: true }), "permission", 1],
  ] as const) {
    const q = quick();
    prepare(q.r);
    const order = q.steps.order();
    order.add('click "One"');
    expect(await q.run(order.end())).toMatchObject({ did: [], left: ['click "One"'], why });
    expect(q.sent("run")).toHaveLength(sends);
    expect(pressed(q.r)).toBe(0);
  }
});

test("7: a list that takes longer than one answer has every step in did once", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add("wait 4s\nwait 4.5s\nwait 5s");
  const round = await q.run(order.end(), 20_000);
  expect(q.sent("more").length).toBeGreaterThan(0);
  expect(round).toMatchObject({ did: ["wait 4s", "wait 4.5s", "wait 5s"], left: [], why: null });
});

test("8: after rest the order goes on; each round has its own steps and one release follows end", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "One"');
  expect((await q.run(order.rest())).did).toEqual(['click "One"']);
  expect(q.r.broker.view().user).toMatchObject({ id: "quick-voice" });
  order.add('click "Two"');
  expect((await q.run(order.end())).did).toEqual(['click "Two"']);
  expect(q.sent("release")).toHaveLength(1);
  free(q.r);
});

test("a step that can't be done ends its round only: the next round goes on, and the Mac stays held between them", async () => {
  const q = quick();
  const find = q.r.rig.on.find!;
  q.r.rig.on.find = (fields) => {
    if ((fields.named as Named).name === "Gone") throw new HelperError("not-found", "No such place.");
    return find(fields);
  };
  const order = q.steps.order();
  order.add('click "One"\nclick "Gone"\nclick "Two"');
  expect(await q.run(order.rest(true))).toMatchObject({ did: ['click "One"'], left: ['click "Gone"', 'click "Two"'], failed: 'click "Gone"', why: "not-found" });
  expect(q.sent("release")).toHaveLength(0);
  order.add('click "Two"');
  expect(await q.run(order.end())).toMatchObject({ did: ['click "Two"'], left: [], failed: null, why: null });
  expect(q.sent("release")).toHaveLength(1);
});

test("a list refused before it was taken is sent again after the wait: what an earlier list left is never run", async () => {
  const calls: string[] = [];
  const ran = (done: number[], stop?: number) =>
    ({ ok: true, run: { id: "r", of: 2, ms: 1, more: false, left: [], done: done.map((line) => ({ line })), snap: null, ...(stop ? { stop: { line: stop, why: { ok: false, refused: "not-found", message: "" } } } : {}) } });
  const runs = [ran([], 1), { ok: false, refused: "paused", message: "" }, ran([1])];
  const q = quick(makeRig(), { agent: async (call) => (calls.push(call.do === "run" ? call.steps.map((s) => s.text).join() : call.do), call.do === "run" ? runs.shift() : { ok: true }) as never });
  const order = q.steps.order();
  order.add('click "Gone"\nclick "Two"');
  expect(await q.run(order.rest(true))).toMatchObject({ left: ['click "Gone"', 'click "Two"'], why: "not-found" });
  order.add('click "Three"');
  expect(await q.run(order.end())).toMatchObject({ did: ['click "Three"'], left: [], why: null });
  expect(calls).toEqual(['click "Gone",click "Two"', 'click "Three"', "wait", 'click "Three"', "release"]);
});

test("a look that is refused shows the screen of the last list, never that of an earlier one", async () => {
  const snap = { id: "s", app: "Mail", bundleId: "com.apple.mail", windowId: 1, title: "Inbox", display: {}, nodes: [] };
  for (const second of ["seen", "refused"]) {
    const run = { id: "r", of: 1, ms: 1, more: false, left: [], done: [{ line: 1 }], snap };
    const runs = [{ ok: true, run }, second === "seen" ? { ok: true, run: { ...run, snap: { ...snap, title: "Sent" } } } : { ok: false, refused: "see-first", message: "" }];
    const q = quick(makeRig(), { agent: async (call) => (call.do === "run" ? runs.shift() : call.do === "see" ? { ok: false, refused: "locked", message: "" } : { ok: true }) as never });
    const order = q.steps.order();
    order.add('click "One"');
    await order.rest(true);
    order.add('click "Two"');
    await order.rest(true);
    const sight = await order.look();
    if (second === "seen") expect(sight?.screen.text).toContain("Sent");
    else expect(sight).toBeNull();
    await order.end();
  }
});

test("the look after a list brings a picture, and the places of the next list belong to it", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "One"');
  await q.run(order.rest(true));
  const sight = await q.run(order.look());
  expect(sight).toMatchObject({ screen: { mac: "Studio", text: expect.stringContaining("Inbox") }, picture: "cGlj" });
  expect(sight!.screen).not.toHaveProperty("image");
  expect(q.sent("release")).toHaveLength(0); // a release would drop the look
  q.r.rig.on.probe = () => ({ probe: { ...q.r.rig.probe, to: q.r.rig.probe.target } });
  order.add("click 30,40\ndrag 300,200 to 400,250");
  expect(await q.run(order.end())).toMatchObject({ did: ["click 30,40", "drag 300,200 to 400,250"], left: [], why: null });
  expect(q.sent("run").map((c) => (c.do === "run" ? c.snap : null))).toEqual([undefined, expect.stringMatching(/^snap-/)]);
  free(q.r);
});

test("9: without a picture in the last look no place is taken, also not one of an earlier picture", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "One"');
  await q.run(order.rest(true));
  await q.run(order.look());
  q.r.rig.on.see = () => ({ snap: { id: "bare", app: "Mail", bundleId: "com.apple.mail", windowId: 1, title: "Inbox", display: {}, nodes: [] } });
  expect(await q.run(order.look())).not.toHaveProperty("picture");
  order.add("click 30,40");
  expect(await q.run(order.end())).toMatchObject({ did: [], left: ["click 30,40"], failed: "click 30,40", why: "bad-line", because: "there was no picture" });
  expect(q.lists()).toHaveLength(1);
});

test("a number of the list and a drag between names are refused with their own reason", async () => {
  for (const [line, because] of [["click 1", "a number of the list"], ['drag "One" to "Two"', "between two places"]] as const) {
    const q = quick();
    const order = q.steps.order();
    order.add('click "One"');
    await q.run(order.rest(true));
    await q.run(order.look());
    order.add(line);
    expect(await q.run(order.end())).toMatchObject({ failed: line, why: "bad-line", because: expect.stringContaining(because) });
    expect(q.lists()).toHaveLength(1);
  }
});

test("a window that is gone after the steps is an answer, not a failure; a Mac that can't be looked at has none", async () => {
  for (const [refused, message, want] of [["not-found", "Mail has no window.", { blind: true, screen: { text: "(no window can be read there now)" } }], ["locked", "", null]] as const) {
    const q = quick(makeRig(), {
      agent: async (call) =>
        (call.do === "see" ? { ok: false, refused, message } : call.do === "run" ? { ok: true, run: { id: "r", of: 1, ms: 1, more: false, left: [], done: [{ line: 1 }], snap: null } } : { ok: true }) as never,
    });
    const order = q.steps.order();
    order.add('click "Close"');
    await order.rest(true);
    const sight = await order.look();
    if (want) expect(sight).toMatchObject(want);
    else expect(sight).toBeNull();
    await order.end();
  }
});

test("9: a broker that throws is 'helper', released, and no step text is logged", async () => {
  const calls: string[] = [];
  const q = quick(makeRig(), {
    agent: async (call) => {
      calls.push(call.do);
      if (call.do === "run") throw new Error("socket closed");
      return { ok: true };
    },
  });
  const order = q.steps.order();
  order.add('type "secret words"');
  expect(await order.end()).toMatchObject({ did: [], left: ['type "secret words"'], why: "helper" });
  expect(calls).toEqual(["run", "release"]);
  expect(logged.join()).toContain("socket closed");
  expect(logged.join()).not.toContain("secret words");
});

test("10: blank lines are ignored; an order without lines sends nothing", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add("");
  order.add("   ");
  expect(await order.end()).toEqual(empty);
  expect(q.calls).toHaveLength(0);
});

test("a step that was sent without proof is unsure, not done", async () => {
  const q = quick();
  q.r.rig.on.act = () => ({ outcome: "unseen" });
  const order = q.steps.order();
  order.add('click "One"');
  expect(await q.run(order.end())).toMatchObject({ did: [], unsure: ['click "One"'], left: [] });
});

test("look gives the screen and releases; it is null when the broker refuses", async () => {
  const q = quick();
  expect(await q.run(q.steps.look())).toMatchObject({ mac: "Studio", text: expect.stringContaining("Inbox") });
  expect(q.calls.map((c) => c.do)).toEqual(["see", "release"]);
  free(q.r);
  const other = quick();
  other.r.rig.grants = { ax: false, screen: false };
  expect(await other.run(other.steps.look())).toBeNull();
});

test("steps for another agent run and look as that agent, and leave the Mac to it", async () => {
  const r = makeRig();
  onScreen(r);
  await see(r, A);
  const calls: AgentCall[] = [];
  const steps = createQuickSteps({ broker: { view: r.broker.view, agent: (call, signal) => (calls.push(call), r.broker.agent(call, signal)) }, mac: () => "Studio", after: r.deps.after, agent: A });
  const order = steps.order();
  order.add('click "One"');
  const round = order.rest(true);
  await r.rig.advance(6_000, 250);
  expect((await round).did).toEqual(['click "One"']);
  const sight = order.look();
  await r.rig.advance(6_000, 250);
  expect(await sight).toMatchObject({ screen: { text: expect.stringContaining("Inbox") } });
  await order.end();
  expect(calls.every((c) => c.agent === A && c.do !== "release")).toBe(true);
  expect(r.broker.view().user?.id).toBe(A.id);
});

test("only for a caller that looks itself no list looks and the one look is calm; a spoken order sends what it always did", async () => {
  for (const own of [true, false]) for (const behind of [undefined, "Mail"]) {
    const r = makeRig(), calls: AgentCall[] = [];
    onScreen(r);
    const steps = createQuickSteps({ broker: { view: r.broker.view, agent: (call, signal) => (calls.push(call), r.broker.agent(call, signal)) }, mac: () => "Studio", after: r.deps.after, agent: A, ...(own ? { ownLook: true } : {}) });
    const order = steps.order(behind ? { behind } : {});
    order.add('click "One"');
    order.add('click "Two"');
    const round = order.rest(true);
    await r.rig.advance(6_000, 250);
    const { did, screen, app } = await round;
    expect([did, screen === null, app]).toEqual([['click "One"', 'click "Two"'], own, own && !behind ? undefined : "Mail"]);
    const sight = order.look();
    await r.rig.advance(2_000, 250);
    expect((await sight)?.picture).toBe("cGlj");
    const where = behind ? ["behind"] : [];
    const list = ["agent", "do", "steps", ...where, ...(own ? ["look"] : [])];
    expect(calls.map((c) => Object.keys(c))).toEqual([list, [...list, "goesOn"], ["agent", "do", "image", ...where, ...(own ? ["calm"] : [])]]);
    if (own) expect(calls).toMatchObject([{ look: false }, { look: false }, { do: "see", image: true, calm: true }]);
  }
});

// ---- several lists are one answer (T-2740; the numbers are the cases of its brief) ----

/** An order on a small Mac; each line is added once the one before it is through. */
function onDesk(wins: Win[], how?: QuickOrderHow, agent?: Agent) {
  const r = makeRig(), calls: AgentCall[] = [], mac = desk(r, wins);
  mac.page = ["Ok"];
  const order = createQuickSteps({ broker: { view: r.broker.view, agent: (call, signal) => (calls.push(call), r.broker.agent(call, signal)) }, mac: () => "Studio", after: r.deps.after, agent }).order(how);
  const time = async <T>(p: Promise<T>): Promise<T> => (await r.rig.advance(6_000, 250), p);
  const say = async (...lines: string[]) => {
    for (const line of lines) await time(Promise.resolve(order.add(line)));
  };
  return { r, mac, order, calls, time, say };
}
const letter = (): Win => ({ id: 6, pid: 10, title: "Letter" }), inbox = (): Win => ({ id: 7, pid: 1, title: "Inbox" });
const github = (): Win => ({ id: 8, pid: 20, title: "", tabs: ["News", "GitHub"] });

for (const agent of [undefined, A])
  test(`answer 2: a program that came in front between two lines gets nothing of the second (${agent ? "an agent" : "the voice"})`, async () => {
    const q = onDesk([letter(), inbox()], undefined, agent);
    await q.say('click "Ok"');
    q.mac.raise(7);
    await q.say('type "x"');
    expect(await q.time(q.order.end())).toMatchObject({ did: ['click "Ok"'], left: ['type "x"'], why: "other-app" });
    expect(q.mac.sent).toEqual(["click 6"]);
  });

test("answer 5: behind, a step that fails goes in front only while no list of the answer went through", async () => {
  for (const first of [true, false]) {
    const q = onDesk([letter(), inbox()], { behind: "Mail" });
    if (first) await q.say('click "Ok"');
    await q.say('click "Gone"');
    expect(await q.time(q.order.rest(true))).toMatchObject({ did: first ? ['click "Ok"'] : [], left: ['click "Gone"'], failed: 'click "Gone"', why: "not-found" });
    expect([first, q.mac.ids(), q.r.rig.last("find")!.behind]).toEqual([first, first ? [6, 7] : [7, 6], first ? { pid: 1, windowId: 7 } : undefined]);
    const from = q.r.rig.calls.length;
    await q.say('click "Ok"');
    expect(q.r.rig.calls.slice(from).find((c) => c.m === "front")!.fields).toEqual(first ? { behind: "Mail" } : {});
    await q.time(q.order.end());
  }
});

test("answer 6: a line that opens a tab waits for the address and Enter, and goes at the end without them", async () => {
  const q = onDesk([github()]);
  await q.say("key cmd+t", 'type "github.com"');
  expect([q.order.holds(), q.calls]).toEqual([true, []]);
  await q.say("key enter");
  expect(q.order.holds()).toBe(false);
  expect([q.mac.sent, q.mac.tabs(8)]).toEqual([["click 8"], ["News", "GitHub"]]);
  expect(await q.time(q.order.rest(true))).toMatchObject({ did: ["key cmd+t", 'type "github.com"', "key enter"], left: [], why: null });
  await q.say('click "Ok"', "key cmd+t");
  expect([q.order.holds(), q.mac.sent.length]).toEqual([true, 2]); // the click is not held up
  expect(await q.time(q.order.rest(true))).toMatchObject({ did: ['click "Ok"', "key cmd+t"], left: [] });
  expect(q.mac.sent).toEqual(["click 8", "click 8", "cmd+t 8"]);
  await q.say("key cmd+t");
  expect(await q.order.cancel()).toMatchObject({ did: [], left: ["key cmd+t"], why: "cancelled" });
});

test("answer 6: a tab line that comes while a list runs waits in the same way, and the lines before it do not", async () => {
  const q = onDesk([github()]);
  q.order.add("wait 1s");
  q.order.add('click "Ok"');
  q.order.add("key cmd+t");
  expect(q.order.holds()).toBe(false);
  await q.time(Promise.resolve());
  expect([q.order.holds(), q.mac.sent]).toEqual([true, ["click 8"]]);
  await q.say('type "github.com"', "key enter");
  expect(q.mac.sent).toEqual(["click 8", "click 8"]);
  q.order.add("wait 1s");
  q.order.add("key cmd+t");
  expect(await q.time(q.order.end())).toMatchObject({ did: expect.arrayContaining(["key cmd+t"]), left: [], why: null });
  expect(q.mac.sent.at(-1)).toBe("cmd+t 8");
});

for (const agent of [undefined, A])
  test(`shown 2: a program that came in front after the look gets nothing of the first line (${agent ? "an agent" : "the voice"})`, async () => {
    const q = onDesk([letter(), inbox()], undefined, agent);
    await q.time(q.order.look());
    q.mac.raise(7);
    await q.say('type "x"');
    expect(await q.time(q.order.rest(true))).toMatchObject({ did: [], left: ['type "x"'], why: "see-first" });
    expect(q.mac.sent).toEqual([]);
    await q.time(q.order.look());
    await q.say('type "x"');
    expect(await q.time(q.order.end())).toMatchObject({ did: ['type "x"'], left: [], why: null });
    expect(q.mac.sent).toEqual(["type 7"]);
  });

const windowOf = (windowId: number) => ({ bundleId: "com.apple.TextEdit", windowId });

for (const agent of [undefined, A])
  test(`answer 9: his click between two lines holds the second back; then it goes in the window of the first, or the session looks again (${agent ? "an agent" : "the voice"})`, async () => {
    for (const back of [true, false]) {
      const q = onDesk([letter(), inbox()], { window: windowOf(6) }, agent);
      await q.say('click "Ok"');
      q.mac.ownerClicks(7);
      q.order.add('type "x"');
      await q.r.rig.advance(2_000, 250);
      expect([back, q.mac.sent]).toEqual([back, ["click 6"]]);
      if (back) q.mac.raise(6);
      await q.r.rig.advance(12_000, 250);
      const round = await q.time(q.order.rest(true));
      expect([back, round.did, round.left, round.why]).toEqual(back ? [true, ['click "Ok"', 'type "x"'], [], null] : [false, ['click "Ok"'], ['type "x"'], "see-first"]);
      if (!back) {
        await q.time(q.order.look());
        await q.say('type "x"');
      }
      await q.time(q.order.end());
      expect([back, q.mac.sent]).toEqual([back, ["click 6", back ? "type 6" : "type 7"]]);
    }
  });

test("shown 3: an order begins in the window its session was shown, whatever the broker showed since; given none, in what is in front", async () => {
  for (const [window, sent] of [[windowOf(6), []], [null, ["type 7"]]] as const) {
    const q = onDesk([letter(), inbox()], { window });
    q.mac.raise(7);
    if (window) await see(q.r, QUICK_AGENT); // a look that came too late for its session
    await q.say('type "x"');
    expect([await q.time(q.order.rest(true)), q.mac.sent]).toMatchObject([{ why: window && "see-first" }, [...sent]]);
    await q.time(q.order.look());
    await q.say('type "y"');
    expect([await q.time(q.order.end()), q.mac.sent]).toMatchObject([{ why: null }, [...sent, "type 7"]]);
  }
});

test("shown 5: told that there is no window to read, a session writes for none: what comes in front gets nothing unless a line names its program", async () => {
  for (const named of [false, true]) {
    const q = onDesk([letter(), inbox()]);
    await q.say('click "Ok"');
    await q.time(q.order.rest(true));
    const look = q.r.rig.on.see;
    q.r.rig.on.see = () => { throw new HelperError("changed", "The app in front has no open window."); };
    expect(await q.time(q.order.look())).toMatchObject({ blind: true });
    q.r.rig.on.see = look;
    q.mac.raise(7);
    await q.say(...(named ? ['app "Mail"'] : []), 'type "x"');
    expect([named, await q.time(q.order.end())]).toMatchObject([named, named ? { left: [], why: null } : { did: [], left: ['type "x"'], why: "see-first" }]);
    expect([named, q.mac.sent]).toEqual([named, ["click 6", ...(named ? ["type 7"] : [])]]);
  }
});

test("shown 4: behind, another window of the program than the session was shown gets nothing, and the order does not go in front for it", async () => {
  const q = onDesk([github(), { id: 5, pid: 10, title: "Note" }, letter()], { behind: "TextEdit", window: windowOf(6) });
  await q.say('click "Ok"');
  expect(await q.time(q.order.rest(true))).toMatchObject({ did: [], left: ['click "Ok"'], why: "see-first" });
  expect([q.mac.sent, q.mac.ids()]).toEqual([[], [8, 5, 6]]);
  await q.time(q.order.look());
  await q.say('click "Ok"');
  expect(await q.time(q.order.end())).toMatchObject({ did: ['click "Ok"'], why: null });
  expect([q.mac.sent, q.mac.ids()]).toEqual([["click 5"], [8, 5, 6]]);
});

test("answer 8: after a look the next list works in what is in front then", async () => {
  const q = onDesk([letter(), inbox()]);
  await q.say('click "Ok"');
  await q.time(q.order.rest(true));
  q.mac.raise(7);
  await q.time(q.order.look());
  await q.say('click "Ok"', 'click "Ok"');
  expect(await q.time(q.order.end())).toMatchObject({ left: [], why: null });
  expect(q.mac.sent).toEqual(["click 6", "click 7", "click 7"]);
});

test("lines that come after the owner's No are told as left, and not run", async () => {
  const q = quick();
  const order = q.steps.order();
  order.add('click "Send"');
  await q.run(Promise.resolve(), 1_000);
  q.r.broker.answer(q.r.broker.view().ask!.id, false);
  await q.run(Promise.resolve());
  order.add('click "Close"');
  expect(await order.end()).toMatchObject({ did: [], left: ['click "Send"', 'click "Close"'], why: "denied" });
  expect(pressed(q.r)).toBe(0);
});

/** One list of `agent` (missing: a spoken order) as its first, while something is in its way for 4 s. */
async function firstList(agent: Agent | undefined, inWay: "busy" | "paused", waitMs?: number) {
  const r = makeRig();
  onScreen(r);
  await see(r, inWay === "busy" ? B : (agent ?? QUICK_AGENT));
  if (inWay === "paused") r.rig.emit({ ev: "owner" });
  const order = createQuickSteps({ broker: r.broker, mac: () => "Studio", after: r.deps.after, agent, waitMs }).order();
  order.add('click "One"');
  const round = order.rest(true);
  await r.rig.advance(4_000, 250);
  const waited = pressed(r) === 0;
  if (inWay === "busy" && waitMs === undefined) await r.broker.agent({ agent: B, do: "release" });
  await r.rig.advance(12_000, 250);
  return { waited, round: await round };
}

for (const inWay of ["busy", "paused"] as const)
  test(`the first list of another agent waits while it is ${inWay}; a spoken order ends at once`, async () => {
    expect(await firstList(A, inWay)).toMatchObject({ waited: true, round: { did: ['click "One"'], left: [], why: null } });
    expect((await firstList(undefined, inWay)).round).toMatchObject({ did: [], left: ['click "One"'], why: inWay });
  });

test("the first list of another agent waits no longer than it may", async () => {
  expect((await firstList(A, "busy", 6_000)).round).toMatchObject({ did: [], left: ['click "One"'], why: "busy", who: B.name });
});

test("a look does not release the Mac under an order that holds it", async () => {
  const q = quick();
  const looking = q.steps.look();
  const order = q.steps.order();
  order.add('click "One"');
  await q.run(looking);
  expect(q.sent("release")).toHaveLength(0);
  expect((await q.run(order.end())).did).toEqual(['click "One"']);
  expect(q.sent("release")).toHaveLength(1);
});

test("a spoken clear notifications goes by his order, and what was done says how many", async () => {
  const r = makeRig();
  const q = quick(r, { agent: (call, signal, words) => r.broker.agent(call, signal, words) });
  let there = 13;
  r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 4 });
  r.rig.on.probe = () => ({ probe: { ...probeOf("", { bundleId: "com.apple.notificationcenterui", title: "", hash: "clear-notifications" }), notifications: there } });
  r.rig.on.act = () => ((there = 2), { outcome: "done", typed: 11 });
  r.rig.asked.word = "asked";
  const order = q.steps.order({ words: () => "tutup semua notifikasi" });
  order.add("clear notifications");
  expect(await q.run(order.end())).toMatchObject({ did: ["clear notifications (Closed 11 notifications, 2 stayed)"], unsure: [], left: [], failed: null });
  expect([pressed(r), r.rig.count("card")]).toEqual([1, 0]);
});

test("a risky step goes by the words of the order it belongs to, and the next order has its own (T-2812)", async () => {
  const r = makeRig();
  const q = quick(r, { agent: (call, signal, words) => r.broker.agent(call, signal, words) });
  r.rig.asked.answer = async () => (r.rig.asked.asked.at(-1)!.said[0]!.text === "kirim pesannya" ? "asked" : "unsure");
  const first = q.steps.order({ words: () => "kirim pesannya" });
  first.add('click "Send"');
  expect(await q.run(first.end())).toMatchObject({ did: ['click "Send"'], failed: null });
  expect([pressed(r), r.rig.count("card")]).toEqual([1, 0]);
  const next = q.steps.order({ words: () => "baca pesannya" });
  next.add('click "Send"');
  await r.rig.advance(6_000, 250);
  expect([pressed(r), r.rig.count("card")]).toEqual([1, 1]); // he is asked, and the order waits for him
  await q.run(next.cancel());
  expect(r.rig.asked.asked.map((a) => a.said)).toEqual([[{ text: "kirim pesannya", minutes: 0 }], [{ text: "baca pesannya", minutes: 0 }]]);
});
