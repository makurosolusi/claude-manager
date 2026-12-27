import { expect, test } from "bun:test";
import { readyToShare, shareAsk } from "../src/toolbox/rules.share.ts";
import { liveVersion } from "../src/toolbox/rules.state.ts";
import { NO_REACH } from "../src/toolbox/scan.reach.ts";
import type { Actor, EventName, HistoryEvent, ToolboxReach } from "../src/toolbox/store.types.ts";

const author: Actor = { agentType: "toolsmith", managerId: "m", device: "d", agentId: "a1" };
const reviewer: Actor = { ...author, agentType: "reviewer", agentId: "a2" };
const site = (...hosts: string[]): ToolboxReach => ({ ...NO_REACH, network: true, hosts });
const sha = (v: number) => String(v).repeat(64);

const ev = (event: EventName, version: number, reach = NO_REACH, over: Partial<HistoryEvent> = {}): HistoryEvent => ({
  at: "2026-01-01", id: "t", version, event, by: author, project: "born", why: "w", sha256: sha(version), reach, ...over,
});
const draft = (v: number, reach = NO_REACH) => [ev("created", v, reach), ev("tested", v, reach)];
const reviewed = (v: number, reach = NO_REACH) => [...draft(v, reach), ev("reviewed", v, reach, { by: reviewer })];
const yes = (v: number, reach = NO_REACH) => ev("approved", v, reach);
const no = (v: number, reach = NO_REACH) => ev("approved", v, reach, { ok: false });
const ask = (...events: HistoryEvent[]) => {
  const got = shareAsk(events, true);
  return got && [got.version, got.answered];
};

test("a reviewed tool, however harmless, is asked about; a draft, a tested and an archived one are not", () => {
  expect(shareAsk(reviewed(1), true)).toEqual({ version: 1, sha256: sha(1), reach: NO_REACH, answered: false });
  for (const events of [[], [ev("created", 1)], draft(1), [...reviewed(1), ev("archived", 1)], [...reviewed(1), ev("reviewed", 1, NO_REACH, { by: reviewer, ok: false })]]) expect(ask(...events)).toBeNull();
  expect(ask(...reviewed(1), ...draft(2))).toEqual([1, false]);
  expect(shareAsk(reviewed(1), false)).toBeNull();
});

test("a yes settles it, also for later versions that reach no further; one that reaches further asks", () => {
  const a = site("a.test");
  expect(ask(...reviewed(1, a), yes(1, a))).toBeNull();
  expect(ask(...reviewed(1, a), yes(1, a), ...reviewed(2, a))).toBeNull();
  expect(ask(...reviewed(1, a), yes(1, a), ...reviewed(2))).toBeNull();
  const wider = [...reviewed(1, a), yes(1, a), ...reviewed(2, site("a.test", "b.test"))];
  expect(ask(...wider)).toEqual([2, false]);
  expect(ask(...wider, no(2, site("a.test", "b.test")))).toEqual([2, true]);
});

test("after a no only something that reaches less, or elsewhere, asks anew", () => {
  const a = site("a.test");
  const refused = [...reviewed(1, a), no(1, a)];
  expect(ask(...refused)).toEqual([1, true]);
  for (const reach of [a, site("a.test", "b.test"), { ...a, project: "read" as const }]) expect(ask(...refused, ...reviewed(2, reach))).toEqual([2, true]);
  for (const reach of [NO_REACH, site("b.test")]) expect(ask(...refused, ...reviewed(2, reach))).toEqual([2, false]);
});

test("a no he changed his mind about no longer silences what reaches further", () => {
  const a = site("a.test");
  const wide = reviewed(3, site("a.test", "b.test"));
  expect(ask(...reviewed(1, a), no(1, a), ...reviewed(2, a), yes(2, a), ...wide)).toEqual([3, false]);
  expect(ask(...reviewed(1, a), no(1, a), yes(1, a), ...wide)).toEqual([3, false]);
  // The yes was taken back again, so both noes stand.
  expect(ask(...reviewed(1, a), no(1, a), ...reviewed(2, a), yes(2, a), no(2, a), ...wide)).toEqual([3, true]);
});

test("a version that needs a secret is passed over and never ready", () => {
  const secret = { ...NO_REACH, secrets: ["K"] };
  expect(ask(...reviewed(1, secret))).toBeNull();
  expect(ask(...reviewed(1), ...reviewed(2, secret))).toEqual([1, false]);
  expect(readyToShare([...reviewed(1, secret), yes(1, secret)], true)).toBeNull();
});

test("the newest version a yes covers is ready until it is recorded as shared", () => {
  expect(readyToShare(reviewed(1), true)).toBeNull();
  const first = [...reviewed(1), yes(1)];
  expect(readyToShare(first, true)).toBe(1);
  expect(readyToShare([...first, ev("archived", 1)], true)).toBeNull();
  const shared = [...first, ev("shared", 1)];
  expect(readyToShare(shared, true)).toBeNull();
  expect(readyToShare([...shared, ...draft(2)], true)).toBeNull();
  expect(readyToShare([...shared, ...reviewed(2)], true)).toBe(2);
  // An older version reviewed late does not replace the newer live one.
  const late = [...shared, ...draft(2), ...reviewed(3), ev("shared", 3), ev("reviewed", 2, NO_REACH, { by: reviewer })];
  expect([readyToShare(late, true), liveVersion(late, true)]).toEqual([null, 3]);
});
