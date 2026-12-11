import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { escalateTick } from "../src/nodes/nodes.escalate.ts";
import { NODES_DEFAULTS } from "../src/nodes/nodes.config.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { appendReport, recordSeen } from "../src/nodes/nodes.outbox.ts";
import type { NotifyEvent } from "../src/host/notify.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MIN = 60_000;
const T0 = 10_000_000;
let db: Database;
let clock: number;
let sent: NotifyEvent[];
let ok: boolean;
let logs: string[];
beforeEach(() => { db = openNodesDb(); clock = T0; sent = []; ok = true; logs = []; writeRole("box"); });

const add = (kind: string, title: string, at = T0) => appendReport(db, { kind, title }, at);
const tick = (min: number | null = 30, nodeName = "box", cmd: string[] | null = ["x"]) => escalateTick({
  db, settings: { escalateAfterMin: min }, notifyCommand: cmd, now: () => clock, log: (l) => logs.push(l), nodeName,
  notify: async (_c, e) => { sent.push(e); return ok ? { ok: true } : { ok: false, error: "boom" }; },
});
const escalated = () => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outbox WHERE escalatedAt IS NOT NULL").get()!.n;

test("off when the setting is null", async () => {
  add("blocker", "stuck");
  clock += 999 * MIN;
  await tick(null);
  expect(sent).toHaveLength(0);
});

test("off when the machine has no role", async () => {
  add("blocker", "stuck");
  clock += 60 * MIN;
  const { rmSync } = await import("node:fs");
  const { roleFile } = await import("../src/nodes/nodes.role.ts");
  rmSync(roleFile());
  await tick();
  expect(sent).toHaveLength(0);
});

test("waits until the item is older than N", async () => {
  add("blocker", "stuck");
  clock += 29 * MIN;
  await tick();
  expect(sent).toHaveLength(0);
});

test("nothing when a listed follower was seen recently", async () => {
  add("alert", "disk full");
  clock += 60 * MIN;
  recordSeen(db, "p1", 0, clock - 5 * MIN);
  await tick();
  expect(sent).toHaveLength(0);
});

test("one notify for several items, with the first title and a count", async () => {
  add("blocker", "first", T0);
  add("approval", "second", T0 + 1);
  add("alert", "third", T0 + 2);
  clock += 31 * MIN;
  await tick();
  expect(sent).toEqual([{ kind: "node", managerId: "nodes", title: "box: first (+2 more)" }]);
  expect(escalated()).toBe(3);
});

test("a single item has no count; a stale follower does not block", async () => {
  add("blocker", "only");
  recordSeen(db, "p1", 0, T0 - 100 * MIN);
  clock += 31 * MIN;
  await tick();
  expect(sent[0]!.title).toBe("box: only");
});

test("a failed notify is logged and retried next tick", async () => {
  add("blocker", "stuck");
  clock += 31 * MIN;
  ok = false;
  await tick();
  expect(escalated()).toBe(0);
  expect(logs.join("\n")).toContain("boom");
  ok = true;
  await tick();
  expect(sent).toHaveLength(2);
  expect(escalated()).toBe(1);
});

test("never escalates the same item twice", async () => {
  add("blocker", "stuck");
  clock += 31 * MIN;
  await tick();
  await tick();
  expect(sent).toHaveLength(1);
});

test("progress and done are never escalated", async () => {
  add("progress", "p");
  add("done", "d");
  clock += 600 * MIN;
  await tick();
  expect(sent).toHaveLength(0);
});

test("items the principal already acked are skipped", async () => {
  const a = add("blocker", "read already");
  recordSeen(db, "p1", a.rowid!, T0 - 100 * MIN);
  clock += 31 * MIN;
  await tick();
  expect(sent).toHaveLength(0);
});

test("titles are sanitized", async () => {
  add("blocker", "bad\x1b[31m red\x07\nline\u0000 two");
  clock += 31 * MIN;
  await tick(30, "bo\nx\x1b[0m");
  expect(sent[0]!.title).toBe("bo x: bad red line two");
});

test("a long first title is cut so the (+K more) tail survives the notifier cut", async () => {
  add("blocker", "x".repeat(150), T0);
  add("alert", "y", T0 + 1);
  clock += 31 * MIN;
  await tick();
  expect(sent[0]!.title.length).toBeLessThanOrEqual(80);
  expect(sent[0]!.title.endsWith("(+1 more)")).toBe(true);
});

test("with no notify command the default notifier is used and the items are marked escalated", async () => {
  add("blocker", "stuck");
  clock += 31 * MIN;
  await tick(30, "box", null);
  expect(sent).toHaveLength(1);
  expect(escalated()).toBe(1);
});

test("escalation runs with the default setting", async () => {
  add("blocker", "stuck");
  clock += NODES_DEFAULTS.escalateAfterMin! * MIN + 1;
  await tick(NODES_DEFAULTS.escalateAfterMin, "box", null);
  expect(NODES_DEFAULTS.escalateAfterMin).toBe(30);
  expect(sent).toHaveLength(1);
});
