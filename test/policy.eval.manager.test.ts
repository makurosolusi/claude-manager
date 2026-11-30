import { beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { bashCaps } from "../src/policy/policy.bash.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { orderPath } from "../src/policy/policy.orders.ts";
import { overlaysPath } from "../src/policy/policy.overlays.ts";
import { DEFAULT_TEST_COMMANDS } from "../src/policy/policy.presets.ts";
import type { HookInput, PolicyConfig, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

// A2 (v2.0.0): a worker's Ask goes to its manager as a deny; bypass and owner orders never lift it (an owner overlay on its row does).
const { ctx, write, call } = useProject();
const SID = "s-1";
const BYPASS = { permission_mode: "bypassPermissions" };
const later = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const snap = (overrides: PolicyConfig["overrides"] = {}, extra: Partial<PolicySnapshot> = {}) =>
  snapshotFor("balanced", overrides, { workersAskManager: true, delegate: { caps: ["shell", "web"], maxTtlMin: 120 }, ...extra });
const worker = (s: PolicySnapshot, command: string, more: HookInput = {}) => call(s, "coder", "Bash", { command }, { session_id: SID, ...more });
const main = (s: PolicySnapshot, command: string, more: HookInput = {}) =>
  decide({ tool_name: "Bash", tool_input: { command }, cwd: ctx.project, session_id: SID, ...more }, s, nodePolicyFs, { HOME: ctx.home });
// The test HOME is per process, so clear the last test's order and overlays.
beforeEach(() => {
  for (const p of [orderPath(SID)!, overlaysPath()]) rmSync(p, { force: true });
});
const overlay = (cap: string, by: string, row = "coder") =>
  write(overlaysPath(), JSON.stringify({ version: 1, overlays: [{ id: "o1", row, cap, until: later(30), by }] }));

describe("worker Ask → its manager", () => {
  test("coder shell Ask: a deny with the grant hint, never echoing the input", () => {
    const r = worker(snap(), "ls zz-marker | wc -l");
    expect(r).toMatchObject({ decision: "deny", row: "coder", cap: "shell", rule: "to-manager:role:coder.shell" });
    expect(r.reason).toBe(
      "claude-manager: coder needs its manager's OK for running shell commands. Stop this step. Report to your manager the exact command and why. " +
      "Never ask the owner, and don't retry until your manager says it is granted. " +
      "Your manager can grant it: grant_worker agentType=coder caps=[shell], or `claude-manager grant coder shell --reason \"why this worker needs it\" --risk medium --reversible no`.",
    );
    expect(r.reason).not.toContain("zz-marker");
  });
  test("delete is not delegated: the owner hint", () => {
    const r = worker(snap(), "rm -rf build");
    expect(r).toMatchObject({ decision: "deny", cap: "delete", rule: "to-manager:role:coder.delete" });
    expect(r.reason).toEndWith("Only the owner can allow deleting folders. Your manager will run it or take it to the owner.");
  });
  test("the main session's Ask stays Ask", () => {
    expect(main(snap(), "git push")).toMatchObject({ decision: "ask", row: "main", cap: "push", rule: "role:main.push" });
  });
  test("workersAskManager off: a worker's Ask stays Ask", () => {
    expect(worker(snap({}, { workersAskManager: false }), "ls | wc -l")).toMatchObject({ decision: "ask", rule: "role:coder.shell" });
  });
  test("a cell the owner set to Allow still runs directly for a worker", () => {
    expect(worker(snap({ coder: { shell: "allow" } }), "ls | wc -l")).toMatchObject({ decision: "allow", rule: "role:coder.shell" });
  });
});

describe("what lifts a worker's Ask", () => {
  test("bypass: worker Ask → to-manager, main Ask → allow", () => {
    expect(worker(snap(), "ls | wc -l", BYPASS)).toMatchObject({ decision: "deny", rule: "to-manager:role:coder.shell" });
    expect(main(snap(), "git push", BYPASS)).toMatchObject({ decision: "allow", rule: "bypass" });
  });
  test("an owner overlay on the worker's row lifts it (the owner's own choice); an owner order lifts main and its session's workers", () => {
    overlay("shell", "owner");
    expect(worker(snap(), "ls | wc -l")).toMatchObject({ decision: "allow", rule: "overlay:o1" });
    write(orderPath(SID)!, JSON.stringify({ caps: ["push"], at: new Date().toISOString(), until: later(30), source: "host" }));
    expect(worker(snap(), "git push")).toMatchObject({ decision: "allow", rule: "order-worker:push" });
    expect(main(snap(), "git push")).toMatchObject({ decision: "allow", rule: "owner-order" });
  });
  test("a manager grant for the worker's row in delegation scope lifts it; outside the scope it does not", () => {
    overlay("shell", `manager:${SID}`);
    expect(worker(snap(), "ls | wc -l")).toMatchObject({ decision: "allow", rule: "overlay:o1" });
    expect(worker(snap({}, { delegate: { caps: [], maxTtlMin: 120 } }), "ls | wc -l").rule).toBe("to-manager:role:coder.shell");
  });
  test("Deny is never lifted: bypass, order and grant together", () => {
    overlay("secrets", `manager:${SID}`);
    write(orderPath(SID)!, JSON.stringify({ caps: ["push"], at: new Date().toISOString(), until: later(30), source: "host" }));
    const s = snap({}, { delegate: { caps: ["secrets"], maxTtlMin: 120 } });
    expect(call(s, "coder", "Read", { file_path: `${ctx.project}/.env` }, { session_id: SID, ...BYPASS })).toMatchObject({ decision: "deny", rule: "role:coder.secrets" });
    expect(main(s, "cat .env", BYPASS)).toMatchObject({ decision: "deny", cap: "secrets" });
  });
  test("asleep: a worker → to-manager, main → asleep:queued", () => {
    const now = new Date();
    const asleep = snap({}, { sleep: { since: now.toISOString(), until: later(60), projectDir: ctx.project, maxContinues: 4 } });
    expect(worker(asleep, "ls | wc -l")).toMatchObject({ decision: "deny", rule: "to-manager:role:coder.shell" });
    expect(main(asleep, "git push")).toMatchObject({ decision: "deny", rule: "asleep:queued:role:main.push" });
  });
});

describe("bashCaps: recursive rm adds delete", () => {
  const caps = (cmd: string) => bashCaps(cmd, [...DEFAULT_TEST_COMMANDS]);
  test("positive: flags, path, prefixes, inside other segments and with `$`", () => {
    for (const cmd of [
      "rm -rf build", "rm -r build", "rm -R build", "rm -fr build", "rm --recursive build", "/bin/rm -rf build", "rm build -rf",
      "sudo rm -rf build", "command rm -r build", "env A=1 rm -r build", "A=1 rm -r build", "ls && rm -rf build", "rm -rf $DIR",
    ]) expect([cmd, caps(cmd)]).toEqual([cmd, expect.arrayContaining(["delete", "shell"])]);
  });
  test("negative: plain rm, quoted text and other programs", () => {
    for (const cmd of [
      "rm build", "rm -f build", "echo 'rm -rf /'", 'git commit -m "rm -rf build"', "grep -r rm src", "ls -R", "find . -delete", "git rm -r build",
    ]) expect([cmd, caps(cmd)]).toEqual([cmd, expect.not.arrayContaining(["delete"])]);
  });
});
