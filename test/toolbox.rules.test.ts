import { describe, expect, test } from "bun:test";
import { goesBeyond, needsOwnerYes } from "../src/toolbox/rules.approval.ts";
import { awaitsOwnerYes, liveVersion, mayRun, sameActor, versionState } from "../src/toolbox/rules.state.ts";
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
    const all = [ev("created", 1, { reach: net }), ev("tested", 1, { ok: true }), ev("reviewed", 1, { by: reviewer }), ev("approved", 1), ev("shared", 1)];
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

  test("what needs a yes", () => {
    expect(needsOwnerYes(NO_REACH, true)).toBe(false);
    expect(needsOwnerYes({ ...NO_REACH, project: "read" }, true)).toBe(false);
    for (const r of [net, { ...NO_REACH, project: "change" as const }, { ...NO_REACH, secrets: ["K"] }]) expect(needsOwnerYes(r, true)).toBe(true);
    expect(needsOwnerYes(NO_REACH, false)).toBe(true);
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

  test("rollback inside the approved set asks nothing", () => {
    const events = [...shipped(1), ...shipped(2), ev("rolled-back", 1)];
    expect(liveVersion(events, true)).toBe(1);
  });

  test("a draft runs only where it was born; archive can be undone", () => {
    const draft = [ev("created", 1)];
    expect([mayRun(draft, 1, "born", true), mayRun(draft, 1, "other", true)]).toEqual([true, false]);
    const live = shipped(1);
    expect(mayRun(live, 1, "other", true)).toBe(true);
    const gone = [...live, ev("archived", 1)];
    expect([versionState(gone, 1, true), liveVersion(gone, true), mayRun(gone, 1, "born", true)]).toEqual(["archived", null, false]);
    const back = [...gone, ev("restored", 1)];
    expect([versionState(back, 1, true), liveVersion(back, true)]).toEqual(["shared", 1]);
  });
});
