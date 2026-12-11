import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Approvals } from "../src/host/approvals.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import type { PermissionRequest } from "../src/host/chat.permission.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { bridgePermission } from "../src/host/manager.permission.ts";
import { SLEEP_UNATTENDED_DENY } from "../src/policy/policy.sleep.constants.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { useTempHome } from "./test.home.ts";

// On an unattended node (no sleep mode on) the manager's own prompts and its questions are denied at once;
// a worker's tool prompt still waits the manager grace window, as while the owner sleeps. The clock is fake.

useTempHome();
const NOW = new Date(2026, 11, 11, 23, 0);
const MIN = 60_000;

function rig(req: Partial<PermissionRequest>) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "unatt-"))); // test-only
  const approvals = new Approvals({ timeoutMin: 60, setTimer: () => 0, clearTimer: () => undefined, audit: () => null });
  const timers: { fn: () => void; ms: number }[] = [];
  const told: string[] = [];
  bridgePermission({
    rec: { id: "m1", cwd } as ManagerRecord, child: { answerPermission: () => undefined } as unknown as ChatProcess,
    req: { requestId: "r1", toolUseId: "tu1", toolName: "Bash", input: { command: "ls" }, suggestions: [], ...req } as PermissionRequest,
    now: NOW, changed: () => undefined, log: () => undefined,
    d: { approvals, loadSnapshot: () => null, onEvent: () => undefined }, notify: async (t) => void told.push(t),
    setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimer: () => undefined,
  });
  return { timers, told, first: () => approvals.pending()[0] ?? approvals.history()[0]! };
}

test("manager's own prompt and AskUserQuestion are denied at once with the node wording", () => {
  writeRole("noc-1");
  const own = rig({});
  expect(own.first()).toMatchObject({ status: "denied", by: "away", message: SLEEP_UNATTENDED_DENY });
  const ask = rig({ toolName: "AskUserQuestion", input: { questions: [] }, agentId: "w1" } as Partial<PermissionRequest>);
  expect(ask.first()).toMatchObject({ status: "denied", by: "away" });
});

test("a worker's tool prompt waits the grace window for its manager, then is denied", () => {
  writeRole("noc-1");
  const r = rig({ agentId: "w1" } as Partial<PermissionRequest>);
  expect(r.first().status).toBe("pending");
  expect(r.timers.map((t) => t.ms)).toEqual([2 * MIN]);
  expect(r.told).toHaveLength(1);
  r.timers[0]!.fn();
  expect(r.first()).toMatchObject({ status: "denied", by: "away" });
});

test("on a machine that is not a node, none of this applies", () => {
  expect(rig({}).first().status).toBe("pending");
});
