import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Approvals } from "../src/host/approvals.ts";
import { longWait } from "../src/host/approvals.wait.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import type { PermissionRequest } from "../src/host/chat.permission.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { bridgePermission } from "../src/host/manager.permission.ts";
import { useTempHome } from "./test.home.ts";

// A helper's harmless card waits 8 h for the owner; everything else keeps 60 min. The clock and timers are fake.

useTempHome();
const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date("2026-12-23T08:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

function project() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "wait-"))); // test-only
  mkdirSync(join(cwd, ".git"));
  writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  mkdirSync(join(cwd, "src"));
  return cwd;
}

type Carried = Parameters<typeof bridgePermission>[0]["carried"];

function card(o: { cwd?: string; tool?: string; input?: Record<string, unknown>; agentId?: string | null; now?: Date; carried?: Carried } = {}) {
  const cwd = o.cwd ?? project();
  const delays: number[] = [];
  const approvals = new Approvals({ timeoutMin: 60, setTimer: (_fn, ms) => delays.push(ms), clearTimer: () => undefined, audit: () => null });
  const req = {
    requestId: "r1", toolUseId: "tu1", toolName: o.tool ?? "Edit", input: o.input ?? { file_path: join(cwd, "src", "a.ts") }, suggestions: [],
    agentId: o.agentId === undefined ? "w1" : o.agentId,
  } as PermissionRequest;
  bridgePermission({
    rec: { id: "m1", cwd } as ManagerRecord, child: { answerPermission: () => true } as unknown as ChatProcess, req, now: o.now ?? NOW,
    changed: () => undefined, log: () => undefined, d: { approvals, loadSnapshot: () => null, onEvent: () => undefined }, ...(o.carried ? { carried: o.carried } : {}),
  });
  return { cwd, approvals, delays, a: approvals.pending()[0]! };
}

describe("which cards wait 8 h", () => {
  test("a safe edit waits past 60 min and the allow runs", () => {
    const { approvals, delays, a } = card();
    expect(delays).toEqual([8 * HOUR]);
    expect(approvals.answer(a.id, "loopback", "allow", {}, at(7 * HOUR)).status).toBe("allowed");
  });

  test("new files, notebooks, worktree files and an allow-listed test line wait too", () => {
    const cwd = project();
    const ok = (tool: string, input: Record<string, unknown>) => longWait(tool, input, cwd, () => undefined);
    expect(ok("Write", { file_path: join(cwd, "new", "deep", "b.ts") })).toBe(true);
    expect(ok("NotebookEdit", { notebook_path: join(cwd, "n.ipynb") })).toBe(true);
    expect(ok("Edit", { file_path: join(cwd, ".claude", "worktrees", "agent-1", "src", "a.ts") })).toBe(true);
    expect(ok("Bash", { command: "bun test test/a.test.ts && bunx tsc --noEmit" })).toBe(true);
  });

  test.each([
    "git push origin main", "git status", "rm -rf dist", "rm a.txt", "bash -c 'ls'", "eval ls", "ls | xargs cat", "cat .env", "cat .e*",
    "echo x > a.txt", "npm publish", "bun run build", "cat $HOME/x",
  ])("Bash %p stays at 60 min", (command) => {
    expect(card({ tool: "Bash", input: { command } }).delays).toEqual([HOUR]);
  });

  test("secret, outside, git, settings and linked paths, MCP and unknown tools stay at 60 min", () => {
    const cwd = project();
    symlinkSync(tmpdir(), join(cwd, "out"));
    symlinkSync(join(tmpdir(), "nowhere-431"), join(cwd, "dangling"));
    const paths = [".env", "../x.ts", "/etc/hosts", ".git/hooks/pre-commit", ".claude/settings.json", "out/x.ts", "dangling"];
    for (const p of paths) expect([p, card({ cwd, input: { file_path: p.startsWith("/") ? p : join(cwd, p) } }).delays]).toEqual([p, [HOUR]]);
    for (const tool of ["mcp__x__write", "SomethingElse"]) expect(card({ cwd, tool }).delays).toEqual([HOUR]);
  });

  test("the manager's own request stays at 60 min", () => {
    expect(card({ agentId: null }).delays).toEqual([HOUR]);
  });
});

describe("a late allow", () => {
  test("is a deny when the branch changed after 60 min, but not before", () => {
    const early = card();
    writeFileSync(join(early.cwd, ".git", "HEAD"), "ref: refs/heads/other\n");
    expect(early.approvals.answer(early.a.id, "loopback", "allow", {}, at(59 * MIN)).status).toBe("allowed");
    const late = card();
    writeFileSync(join(late.cwd, ".git", "HEAD"), "ref: refs/heads/other\n");
    expect(late.approvals.answer(late.a.id, "loopback", "allow", {}, at(2 * HOUR))).toMatchObject({ status: "denied", message: expect.stringContaining("branch changed") });
  });

  test("by a manager is a deny after 60 min, but not before", () => {
    const early = card();
    expect(early.approvals.answer(early.a.id, "manager:m1", "allow", {}, at(59 * MIN)).status).toBe("allowed");
    const late = card();
    expect(late.approvals.answer(late.a.id, "manager:m1", "allow", {}, at(61 * MIN))).toMatchObject({ status: "denied", message: expect.stringContaining("only the owner") });
  });
});

describe("after a host handoff", () => {
  test("a card restored at 7 h has 1 h left and keeps the old branch", () => {
    const cwd = project();
    const r = card({ cwd, now: at(7 * HOUR), carried: { id: "a1", createdAt: NOW.toISOString(), branch: "ref: refs/heads/old" } });
    expect(r.delays).toEqual([HOUR]);
    expect([r.a.id, r.a.createdAt]).toEqual(["a1", NOW.toISOString()]);
    expect(r.approvals.answer("a1", "loopback", "allow", {}, at(7 * HOUR + MIN)).status).toBe("denied");
  });

  test("a short card stays short and its clock does not start again", () => {
    expect(card({ now: at(50 * MIN), carried: { createdAt: NOW.toISOString() } }).delays).toEqual([10 * MIN]);
  });
});
