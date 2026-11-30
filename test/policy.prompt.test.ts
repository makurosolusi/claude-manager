import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workersOnlyOutput } from "../src/commands/hook.permission.ts";
import { workerDecision } from "../src/host/manager.permission.ts";
import { effectivePolicy, extraPathsSnapshot } from "../src/policy/policy.effective.ts";
import { cwdKey } from "../src/policy/policy.scratch.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { baseConfig, policyConfig, snapshotFor } from "./policy.eval.fixture.ts";

// `promptRule` through both PermissionRequest callers: the installed hook and the host.
const SESSION = "01234567-89ab-cdef-0123-456789abcdef"; // test-only
const KEYS = ["HOME", "CLAUDE_CODE_TMPDIR", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR"];
let root = "", home = "", project = "", scratch = "", snap: PolicySnapshot;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "prompt-")));
  [home, project] = [join(root, "home"), join(root, "project")];
  scratch = join(root, `claude-${process.getuid!()}`, cwdKey(project), SESSION, "scratchpad");
  for (const d of [join(home, ".claude", "agents"), join(project, ".husky"), scratch]) mkdirSync(d, { recursive: true });
  for (const role of ["steward", "coder"]) writeFileSync(join(home, ".claude", "agents", `${role}.md`), "x");
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, { HOME: home, CLAUDE_CODE_TMPDIR: root });
  const base = snapshotFor("autonomous", {}, { workersAskManager: true, projectDir: project });
  const all = { ...base.matrix.coder!, read: "allow", edit: "allow", shell: "allow", web: "allow", mcp: "allow", git: "allow", push: "allow", agents: "allow", secrets: "allow", control: "allow", delete: "allow" } as const;
  snap = { ...base, matrix: { ...base.matrix, coder: all, unknown: all }, extraPaths: extraPathsSnapshot(effectivePolicy({ ...baseConfig(), policy: policyConfig("autonomous") })) };
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(root, { recursive: true, force: true });
});

type Call = { row?: string; tool?: string; input: Record<string, unknown>; mode?: string | null; s?: PolicySnapshot | null };
const hook = ({ row = "coder", tool = "Write", input, mode = "default", s = snap }: Call) => {
  const out = workersOnlyOutput({ agent_id: "w1", agent_type: row, session_id: SESSION, cwd: project, tool_name: tool, tool_input: input, ...(mode ? { permission_mode: mode } : {}) }, s, () => null);
  return JSON.parse(out).hookSpecificOutput.decision.behavior as string;
};
const host = ({ row = "coder", tool = "Write", input, mode = "default", s = snap }: Call) =>
  workerDecision({ toolName: tool, input, cwd: project, agentType: row, ...(mode ? { permissionMode: mode } : {}) }, s)!.decision;
const both = (c: Call) => [hook(c), host(c)];
const ALLOW = ["allow", "allow"];
const DENY = ["deny", "deny"];
const file = (p: string) => ({ file_path: p, content: "x" });
const claudeMd = () => file(join(home, ".claude", "CLAUDE.md"));

describe("worker permission prompts", () => {
  test("steward: Read, Edit and Write of ~/.claude/CLAUDE.md are allowed", () => {
    for (const tool of ["Read", "Edit", "Write"]) expect([tool, ...both({ row: "steward", tool, input: claudeMd() })]).toEqual([tool, ...ALLOW]);
  });

  test("any other file tool is denied on the same path", () => {
    for (const tool of ["MultiEdit", "Grep", "Glob", "LSP"]) expect([tool, ...both({ row: "steward", tool, input: { ...claudeMd(), path: join(home, ".claude", "CLAUDE.md") } })]).toEqual([tool, ...DENY]);
  });

  test("a coder whose whole row is Allow is denied outside extraPaths, in the project too", () => {
    for (const p of [join(project, "src/a.ts"), join(project, ".husky/pre-commit"), join(project, ".git/hooks/pre-commit"), join(home, ".zshrc"), join(project, ".claude/worktrees/w/a.ts")]) {
      expect([p, ...both({ input: file(p) })]).toEqual([p, ...DENY]);
    }
  });

  test("shell, MCP, web and question tools are denied, sandboxed or not", () => {
    for (const input of [{ command: "bun test" }, { command: "ls" }, { command: "ls", dangerouslyDisableSandbox: true }]) expect(both({ tool: "Bash", input })).toEqual(DENY);
    expect(both({ tool: "Bash", row: "steward", input: { command: "diff -u ~/.claude/CLAUDE.md ~/.claude/CLAUDE.md.bak-2026-11-30" } })).toEqual(DENY);
    for (const tool of ["mcp__x__y", "WebFetch", "AskUserQuestion", "ExitPlanMode", "Agent"]) expect([tool, ...both({ tool, input: claudeMd() })]).toEqual([tool, ...DENY]);
    expect(both({ row: "steward", input: { ...claudeMd(), dangerouslyDisableSandbox: true } })).toEqual(DENY);
  });

  test("plan mode, an unknown mode and a missing snapshot are denied", () => {
    expect(both({ row: "steward", input: claudeMd(), mode: "plan" })).toEqual(DENY);
    expect(both({ row: "steward", input: claudeMd(), mode: null })).toEqual(DENY);
    expect(both({ row: "steward", input: claudeMd(), s: null })).toEqual(DENY);
  });

  test("a row whose own cell isn't Allow is denied", () => {
    const s: PolicySnapshot = { ...snap, matrix: { ...snap.matrix, steward: { ...snap.matrix.steward!, edit: "ask" } } };
    expect(both({ row: "steward", input: claudeMd(), s })).toEqual(DENY);
    expect(both({ row: "steward", input: file(join(scratch, "a.txt")), s })).toEqual(DENY);
  });

  test("identity binding: a project-scope steward.md, or no user-scope one, denies", () => {
    mkdirSync(join(project, ".claude", "agents"), { recursive: true });
    writeFileSync(join(project, ".claude", "agents", "steward.md"), "x");
    expect(both({ row: "steward", input: claudeMd() })).toEqual(DENY);
    rmSync(join(project, ".claude"), { recursive: true });
    rmSync(join(home, ".claude", "agents", "steward.md"));
    expect(both({ row: "steward", input: claudeMd() })).toEqual(DENY);
  });

  test("hard exclusions, a second target outside and a symlink out are denied", () => {
    for (const p of [".claude/settings.json", ".claude/agents/steward.md", ".claude-manager/config.json", ".ssh/CLAUDE.md"]) {
      expect([p, ...both({ row: "steward", input: file(join(home, p)) })]).toEqual([p, ...DENY]);
    }
    expect(both({ row: "steward", input: { ...claudeMd(), notebook_path: join(home, ".zshrc") } })).toEqual(DENY);
    symlinkSync(join(home, ".zshrc"), join(home, ".claude", "CLAUDE.md"));
    expect(both({ row: "steward", input: claudeMd() })).toEqual(DENY);
  });

  test("the session scratchpad: allowed by the hook for a role row, never for unknown or a secret; the host has no session id and denies", () => {
    const input = file(join(scratch, "a.txt"));
    expect(hook({ input })).toBe("allow");
    expect(hook({ tool: "NotebookEdit", input: { notebook_path: join(scratch, "a.ipynb") } })).toBe("allow");
    expect(host({ input })).toBe("deny");
    expect(hook({ input: file(join(scratch, ".env")) })).toBe("deny");
    expect(hook({ input: file(join(scratch, "..", "a.txt")) })).toBe("deny");
    expect(hook({ row: "general-purpose", input })).toBe("deny");
    // A row without extraPaths keeps its row beside project agents, but its prompts are denied.
    mkdirSync(join(project, ".claude", "agents"), { recursive: true });
    expect(hook({ input })).toBe("allow");
    writeFileSync(join(project, ".claude", "agents", "any.md"), "x");
    expect(hook({ input })).toBe("deny");
  });
});
