import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AgentCall, Named } from "../src/desktop/desktop.types.ts";
import { createQuickSteps, type QuickRound, type QuickStepsDeps } from "../src/server/quick.steps.ts";
import { A, makeRig, MIN, NEVER, probeOf, type Rig, see, settle } from "./desktop.rig.ts";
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

for (const bad of ['read "x"', "click 5,5"]) {
  test(`3: ${bad} is a bad line: its list is not sent, later lines are ignored`, async () => {
    const q = quick();
    const order = q.steps.order();
    order.add('click "One"');
    order.add('click "Two"');
    order.add(bad);
    await q.run(Promise.resolve());
    order.add('click "Three"');
    const round = await q.run(order.end());
    expect(q.lists()).toEqual([['click "One"']]);
    expect(round).toMatchObject({ did: ['click "One"'], left: ['click "Two"', bad], why: "bad-line" });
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
