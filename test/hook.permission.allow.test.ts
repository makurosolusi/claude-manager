import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { permissionOutput } from "../src/commands/hook.permission.ts";
import { WORKER_PROMPT_DENY } from "../src/host/worker.deny.ts";
import { effectivePolicy, extraPathsSnapshot } from "../src/policy/policy.effective.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { hookEnv } from "./hook.fixture.ts";
import { baseConfig, policyConfig, snapshotFor } from "./policy.eval.fixture.ts";

const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
const DENY = permissionOutput({ behavior: "deny", message: WORKER_PROMPT_DENY });
const ALLOW = JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });

/** Balanced matrix + steward extraPaths, with the coder's shell set to Ask; written as the compiled snapshot. */
function setup(write = true) {
  const e = hookEnv(write);
  mkdirSync(join(e.home, ".claude"), { recursive: true });
  writeFileSync(join(e.home, ".claude", "CLAUDE.md"), "x");
  mkdirSync(join(e.home, ".claude", "agents"), { recursive: true });
  writeFileSync(join(e.home, ".claude", "agents", "steward.md"), "x"); // the user-scope agent install writes
  if (write) {
    const base = snapshotFor("balanced", {}, { workersAskManager: true });
    const snap: PolicySnapshot = {
      ...base, projectDir: e.project,
      matrix: { ...base.matrix, coder: { ...base.matrix.coder!, shell: "ask" } },
      extraPaths: extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy: policyConfig("balanced") })),
    };
    writeFileSync(join(e.app, "policy.compiled.json"), JSON.stringify(snap));
  }
  return e;
}

async function run(e: ReturnType<typeof hookEnv>, over: Record<string, unknown>) {
  const input = { hook_event_name: "PermissionRequest", session_id: "s1", cwd: e.project, agent_id: "w1", permission_mode: "default", ...over };
  const proc = Bun.spawn(["bun", CLI, "hook", "permission-request", "--workers-only"], { env: e.env, stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "pipe" });
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return out;
}
const write = (e: ReturnType<typeof hookEnv>, agent_type: string, extra: Record<string, unknown> = {}) =>
  ({ agent_type, tool_name: "Write", tool_input: { file_path: join(e.home, ".claude", "CLAUDE.md"), content: "y" }, ...extra });

describe("--workers-only approves only file tools on the row's extraPaths", () => {
  test("steward Write to ~/.claude/CLAUDE.md (and its dated backup): allow, audited prompt-allow", async () => {
    const e = setup();
    try {
      expect(await run(e, write(e, "steward"))).toBe(ALLOW);
      const bak = { tool_input: { file_path: join(e.home, ".claude", "CLAUDE.md.bak-2026-11-30"), content: "y" } };
      expect(await run(e, write(e, "steward", bak))).toBe(ALLOW);
      const lines = e.auditLines().map((l) => JSON.parse(l));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({ decision: "allow", rule: "prompt-allow:role:steward.edit", role: "worker", tool: "Write" });
    } finally {
      e.cleanup();
    }
  });

  test("a project-scope .claude/agents/steward.md (a cloned repo's) overrides ours: the steward Write is denied", async () => {
    const e = setup();
    try {
      mkdirSync(join(e.project, ".claude", "agents"), { recursive: true });
      writeFileSync(join(e.project, ".claude", "agents", "steward.md"), "x");
      expect(await run(e, write(e, "steward"))).toBe(DENY);
    } finally {
      e.cleanup();
    }
  });

  test("coder Write to the same path, and coder Bash with shell Ask: deny, audited to-manager:prompt", async () => {
    const e = setup();
    try {
      expect(await run(e, write(e, "coder"))).toBe(DENY);
      expect(await run(e, { agent_type: "coder", tool_name: "Bash", tool_input: { command: "touch x" } })).toBe(DENY);
      expect(e.auditLines().map((l) => JSON.parse(l).rule)).toEqual(["to-manager:prompt", "to-manager:prompt"]);
    } finally {
      e.cleanup();
    }
  });

  test("a worker in bypass with an Ask cell is still denied (workers don't get bypass)", async () => {
    const e = setup();
    try {
      expect(await run(e, { agent_type: "coder", permission_mode: "bypassPermissions", tool_name: "Bash", tool_input: { command: "touch x" } })).toBe(DENY);
    } finally {
      e.cleanup();
    }
  });

  test("a missing snapshot fails closed", async () => {
    const e = setup(false);
    try {
      expect(await run(e, write(e, "steward"))).toBe(DENY);
    } finally {
      e.cleanup();
    }
  });

  test("workersAskManager off: the owner's dialog decides (no output)", async () => {
    const e = setup();
    try {
      const path = join(e.app, "policy.compiled.json");
      const snap = JSON.parse(await Bun.file(path).text());
      writeFileSync(path, JSON.stringify({ ...snap, workersAskManager: false }));
      expect(await run(e, write(e, "steward"))).toBe("");
    } finally {
      rmSync(e.root, { recursive: true, force: true });
    }
  });
});
