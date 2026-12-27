import { describe, expect, test } from "bun:test";
import { goesBeyond } from "../src/toolbox/rules.approval.ts";
import { awaitsOwnerYes, declaredReach, liveVersion, mayRun, sameActor, seenMoreThanDeclared, seenReach, versionState } from "../src/toolbox/rules.state.ts";
import { NO_REACH } from "../src/toolbox/scan.reach.ts";
import type { Actor, EventName, HistoryEvent, ToolboxReach } from "../src/toolbox/store.types.ts";

const author: Actor = { agentType: "toolsmith", managerId: "m", device: "d", agentId: "a1", session: "s" };
const reviewer: Actor = { ...author, agentType: "reviewer", agentId: "a2" };
const net: ToolboxReach = { ...NO_REACH, network: true, hosts: ["a.test"] };
const sha = (v: number) => String(v).repeat(64);

const ev = (event: EventName, version: number, over: Partial<HistoryEvent> = {}): HistoryEvent => ({
  at: "2026-01-01", id: "t", version, event, by: author, project: "born", why: "w", sha256: sha(version), reach: NO_REACH, ...over,
});
/** Written, tested, reviewed and shared. */
const shipped = (v: number, reach = NO_REACH) => [
  ev("created", v, { reach }), ev("tested", v, { reach, ok: true }), ev("reviewed", v, { reach, by: reviewer, ok: true }), ev("shared", v, { reach }),
];

describe("toolbox rules", () => {
  test("walks draft, tested, reviewed, approved, shared", () => {
    const all = [ev("created", 1, { reach: net }), ev("tested", 1, { ok: true }), ev("reviewed", 1, { by: reviewer }), ev("approved", 1, { reach: net }), ev("shared", 1)];
    expect(all.map((_, i) => versionState(all.slice(0, i + 1), 1, true))).toEqual(["draft", "tested", "reviewed", "approved", "shared"]);
  });

  test("events count only for the same content", () => {
    const events = [ev("created", 1), ev("tested", 1, { sha256: sha(9) })];
    expect(versionState(events, 1, true)).toBe("draft");
    expect(versionState([ev("created", 1), ev("tested", 1, { ok: false })], 1, true)).toBe("draft");
  });

  test("the author cannot review", () => {
    const events = [ev("created", 1), ev("tested", 1), ev("reviewed", 1), ev("shared", 1)];
    expect(versionState(events, 1, true)).toBe("tested");
    expect(liveVersion(events, true)).toBeNull();
    expect(sameActor(author, reviewer)).toBe(false);
    expect(sameActor(author, { agentType: "reviewer", managerId: "x", device: "y" })).toBe(true);
  });

  test("every tool waits for his yes, harmless ones too", () => {
    for (const r of [NO_REACH, { ...NO_REACH, project: "read" as const }, net, { ...NO_REACH, project: "change" as const }]) {
      const waiting = shipped(1, r);
      expect([awaitsOwnerYes(waiting, 1, true), awaitsOwnerYes(waiting, 1, false), liveVersion(waiting, true), mayRun(waiting, 1, "other", true, true)]).toEqual([true, true, null, false]);
      const yes = [...waiting, ev("approved", 1, { reach: r })];
      expect([awaitsOwnerYes(yes, 1, true), liveVersion(yes, true), mayRun(yes, 1, "other", true, true)]).toEqual([false, 1, true]);
    }
  });

  test("a yes covers no earlier version, and a tool that needs a secret is never live", () => {
    const later = [...shipped(1), ...shipped(2), ev("approved", 2)];
    expect([awaitsOwnerYes(later, 1, true), awaitsOwnerYes(later, 2, true), liveVersion(later, true)]).toEqual([true, false, 2]);
    const secret = { ...NO_REACH, secrets: ["K"] };
    expect(liveVersion([...shipped(1, secret), ev("approved", 1, { reach: secret })], true)).toBeNull();
  });

  test("only a wider reach asks again", () => {
    expect(goesBeyond(net, net)).toBe(false);
    for (const wider of [{ ...net, project: "change" as const }, { ...net, project: "read" as const }, { ...net, secrets: ["K"] }, { ...net, hosts: ["b.test"] }])
      expect(goesBeyond(wider, net)).toBe(true);
    const v1 = [...shipped(1, net).slice(0, 3), ev("approved", 1, { reach: net }), ev("shared", 1, { reach: net })];
    const same = [...v1, ...shipped(2, net)];
    expect(awaitsOwnerYes(same, 2, true)).toBe(false);
    expect(liveVersion(same, true)).toBe(2);
    const wide = [...v1, ...shipped(2, { ...net, secrets: ["K"] })];
    expect(awaitsOwnerYes(wide, 2, true)).toBe(true);
    expect(versionState(wide, 2, true)).toBe("reviewed");
    expect(liveVersion(wide, true)).toBe(1);
    // Where nothing is enforced, a yes covers only the content it was given for.
    expect(awaitsOwnerYes(same, 2, false)).toBe(true);
  });

  test("reading the project is further than leaving it alone, and changing it further than reading, online or not", () => {
    const steps = (["none", "read", "change"] as const).map((project) => ({ ...NO_REACH, project }));
    expect(steps.map((next) => steps.map((approved) => goesBeyond(next, approved)))).toEqual([[false, false, false], [true, false, false], [true, true, false]]);
  });

  test("an undone answer counts nowhere", () => {
    const undone = [...shipped(1), ev("approved", 1, { unconfined: true }), ev("unanswered", 1)];
    expect([awaitsOwnerYes(undone, 1, true), awaitsOwnerYes(undone, 1, false), versionState(undone, 1, true), liveVersion(undone, true)]).toEqual([true, true, "reviewed", null]);
    // Another content's undo changes nothing here.
    expect(liveVersion([...shipped(1), ev("approved", 1), ev("unanswered", 1, { sha256: sha(9) })], true)).toBe(1);
  });

  test("asks by the declared reach, and shows what was seen beyond it", () => {
    const wide: ToolboxReach = { project: "change", network: true, hosts: [], secrets: ["*"] };
    const events = [ev("created", 1), ev("tested", 1, { reach: wide }), ev("reviewed", 1, { by: reviewer }), ev("approved", 1), ev("shared", 1)];
    expect(declaredReach(events, 1)).toEqual(NO_REACH);
    expect(seenReach(events, 1)).toEqual(wide);
    expect([seenMoreThanDeclared(events, 1), seenMoreThanDeclared(shipped(1), 1)]).toEqual([true, false]);
    expect([awaitsOwnerYes(events, 1, true), liveVersion(events, true)]).toEqual([false, 1]);
  });

  test("a yes covers only what the owner was shown", () => {
    const secret = { ...net, secrets: ["K"] };
    const events = [...shipped(1, net), ev("approved", 1, { reach: net }), ev("reviewed", 1, { by: reviewer, reach: secret }), ...shipped(2, secret)];
    expect(awaitsOwnerYes(events, 2, true)).toBe(true);
    expect(awaitsOwnerYes(events, 1, true)).toBe(false);
  });

  test("unconfined needs a yes to that content, given for running without limits", () => {
    const limited = [...shipped(1), ev("approved", 1)];
    expect([awaitsOwnerYes(limited, 1, false), liveVersion(limited, false), versionState(limited, 1, false)]).toEqual([true, null, "reviewed"]);
    const free = [...shipped(1, net), ev("approved", 1, { reach: net, unconfined: true }), ...shipped(2, net)];
    expect([awaitsOwnerYes(free, 1, false), awaitsOwnerYes(free, 1, true), awaitsOwnerYes(free, 2, true)]).toEqual([false, false, false]);
    expect(awaitsOwnerYes(free, 2, false)).toBe(true);
    const taken = [...free, ev("approved", 1, { ok: false })];
    expect(awaitsOwnerYes(taken, 1, false)).toBe(true);
  });

  test("an unconfined computer runs no draft without that yes", () => {
    const draft = [ev("created", 1)];
    expect([mayRun(draft, 1, "born", false), mayRun(draft, 1, "born", true)]).toEqual([false, true]);
    const free = [...draft, ev("approved", 1, { unconfined: true })];
    expect([mayRun(free, 1, "born", false), mayRun(free, 1, "other", false)]).toEqual([true, false]);
  });

  test("network with no named host is wider than a list of hosts", () => {
    expect(goesBeyond({ ...net, hosts: [] }, net)).toBe(true);
    expect(goesBeyond({ ...net, hosts: [] }, { ...net, hosts: [] })).toBe(false);
  });

  test("the owner's no keeps that version at home, whatever else would cover it", () => {
    const v1 = [...shipped(1, net), ev("approved", 1, { reach: net })];
    for (const reach of [net, NO_REACH]) {
      const events = [...v1, ...shipped(2, reach), ev("approved", 2, { reach, ok: false })];
      expect([awaitsOwnerYes(events, 2, true), versionState(events, 2, true)]).toEqual([true, "reviewed"]);
      expect([mayRun(events, 2, "born", true, true), mayRun(events, 2, "other", true, true), mayRun(events, 2, "born", false, true)]).toEqual([true, false, false]);
      // v1 stays live and runnable.
      expect([awaitsOwnerYes(events, 1, true), liveVersion(events, true), mayRun(events, 1, "other", true, true)]).toEqual([false, 1, true]);
      const lifted = [...events, ev("approved", 2, { reach })];
      expect([awaitsOwnerYes(lifted, 2, true), liveVersion(lifted, true), mayRun(lifted, 2, "born", true)]).toEqual([false, 2, true]);
    }
  });

  test("a yes for any host covers named ones", () => {
    const any = { ...net, hosts: [] };
    expect(goesBeyond(net, any)).toBe(false);
    expect(goesBeyond(net, NO_REACH)).toBe(true);
    const events = [...shipped(1, any), ev("approved", 1, { reach: any }), ...shipped(2, net)];
    expect(awaitsOwnerYes(events, 2, true)).toBe(false);
  });

  test("a recorded any-host reach is not hidden behind a list", () => {
    const events = [ev("created", 1, { reach: net }), ev("reviewed", 1, { by: reviewer, reach: { ...net, hosts: [] } })];
    expect(seenMoreThanDeclared(events, 1)).toBe(true);
    expect(seenReach(events, 1).hosts).toEqual([]);
  });

  test("rollback inside the approved set asks nothing", () => {
    const events = [...shipped(1), ev("approved", 1), ...shipped(2), ev("rolled-back", 1)];
    expect(liveVersion(events, true)).toBe(1);
  });

  test("a draft runs only where it was born; archive can be undone", () => {
    const draft = [ev("created", 1)];
    expect([mayRun(draft, 1, "born", true), mayRun(draft, 1, "other", true)]).toEqual([true, false]);
    const live = [...shipped(1), ev("approved", 1)];
    // While sharing is closed a live version stays in its project too.
    expect([mayRun(live, 1, "other", true, true), mayRun(live, 1, "other", true, false), mayRun(live, 1, "born", true, false)]).toEqual([true, false, true]);
    const gone = [...live, ev("archived", 1)];
    expect([versionState(gone, 1, true), liveVersion(gone, true), mayRun(gone, 1, "born", true)]).toEqual(["archived", null, false]);
    const back = [...gone, ev("restored", 1)];
    expect([versionState(back, 1, true), liveVersion(back, true)]).toEqual(["shared", 1]);
  });
});
