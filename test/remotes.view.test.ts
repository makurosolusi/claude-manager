import { expect, test } from "bun:test";
import type { NodeSummary } from "../src/nodes/nodes.view.types.ts";
import { driftText, healthOf, latencySummary, needsAttention, suggestName, summarize, tunnelLine, visibleRemotes } from "../src/web/lib/remotes.view.ts";

const node = (over: Partial<NodeSummary> = {}): NodeSummary => ({ name: "a", alias: "a-host", state: "ok", online: true, version: "1.2.0", protocol: 1, mismatch: false, lastSeenAt: 1, lastError: null, unacked: 0, blockers: 0, asks: 0, remote: null, ...over });
const down = new Map([["c", { state: "down" as const }]]);

test("summarize counts remotes, online, unread and blockers", () => {
  expect(summarize([])).toEqual({ remotes: 0, online: 0, unread: 0, blockers: 0 });
  expect(summarize([node({ unacked: 3, blockers: 1 }), node({ name: "b", online: false, unacked: 2 })])).toEqual({ remotes: 2, online: 1, unread: 5, blockers: 1 });
});

test("needsAttention and healthOf rank offline, blockers, asks, a broken tunnel and drift", () => {
  expect(needsAttention(node())).toBe(false);
  expect(healthOf(node())).toEqual({ tone: "success", label: "Healthy" });
  expect(healthOf(node({ online: false })).tone).toBe("danger");
  expect(healthOf(node({ mismatch: true })).label).toBe("Protocol mismatch");
  expect(healthOf(node({ blockers: 1 })).label).toBe("Blocked");
  expect(healthOf(node({ asks: 1 })).tone).toBe("warning");
  expect(healthOf(node({ drift: "behind" })).tone).toBe("warning");
  expect(healthOf(node({ drift: "ahead" })).tone).toBe("success");
  expect(needsAttention(node({ name: "c" }), { state: "reconnecting" })).toBe(true);
  expect(needsAttention(node(), { state: "connected" })).toBe(false);
});

test("visibleRemotes searches name, address and version, filters, and sorts blocked first", () => {
  const list = [node({ name: "zed" }), node({ name: "beta", alias: "10.0.0.9", version: "2.0.0" }), node({ name: "c", online: true }), node({ name: "alpha", blockers: 2 }), node({ name: "off", online: false })];
  expect(visibleRemotes(list, down, "", "all").map((n) => n.name)).toEqual(["alpha", "c", "off", "beta", "zed"]);
  expect(visibleRemotes(list, down, "", "online").map((n) => n.name)).toEqual(["alpha", "c", "beta", "zed"]);
  expect(visibleRemotes(list, down, "", "attention").map((n) => n.name)).toEqual(["alpha", "c", "off"]);
  expect(visibleRemotes(list, down, " 10.0.0 ", "all").map((n) => n.name)).toEqual(["beta"]);
  expect(visibleRemotes(list, down, "V2.0", "all").map((n) => n.name)).toEqual(["beta"]);
  expect(visibleRemotes(list, down, "nothing", "all")).toEqual([]);
});

test("driftText warns only when the remote is behind or ahead", () => {
  expect(driftText("behind")).toContain("update claude-manager");
  expect(driftText("ahead")).toContain("Newer");
  expect(driftText(null)).toBeNull();
  expect(driftText(undefined)).toBeNull();
});

test("latencySummary gives the median of answered probes and counts misses", () => {
  expect(latencySummary(undefined)).toEqual({ median: null, missed: 0, max: 0 });
  expect(latencySummary([null, null])).toEqual({ median: null, missed: 2, max: 0 });
  expect(latencySummary([30, null, 10, 20])).toEqual({ median: 20, missed: 1, max: 30 });
});

test("tunnelLine explains a stopped service or a broken tunnel, and is silent otherwise", () => {
  const t = { name: "a", localPort: 1, remotePort: 2, state: "down", reason: "auth denied", nextRetryAt: null, outageSince: null, latencyMs: null } as const;
  expect(tunnelLine(t, true)).toBe("auth denied");
  expect(tunnelLine({ ...t, reason: null }, true)).toBe("The tunnel is not up.");
  expect(tunnelLine({ ...t, state: "connected" }, true)).toBeNull();
  expect(tunnelLine(undefined, false)).toContain("background service");
});

test("suggestName makes an ssh address into a valid remote name", () => {
  expect(suggestName("me@build-box")).toBe("build-box");
  expect(suggestName("  10.0.0.5 ")).toBe("10.0.0.5");
  expect(suggestName("-weird host!")).toBe("weird-host-");
  expect(suggestName("")).toBe("");
});
