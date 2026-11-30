import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { permissionOutput } from "../src/commands/hook.permission.ts";
import { WORKER_PROMPT_DENY } from "../src/host/worker.deny.ts";
import { hookEnv } from "./hook.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";

// Nothing answers a worker's prompt with allow: not an Allow cell, not extraPaths, not bypass. It goes to its manager.
const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
const DENY = permissionOutput({ behavior: "deny", message: WORKER_PROMPT_DENY });
let e: ReturnType<typeof hookEnv>;
const snapshot = (workersAskManager: boolean) => ({
  ...snapshotFor("autonomous", {}, { workersAskManager }), projectDir: e.project, extraPaths: { steward: [{ glob: "~/.claude/CLAUDE.md", re: "^~/\\.claude/CLAUDE\\.md$" }] },
});
const save = (data: unknown) => writeFileSync(join(e.app, "policy.compiled.json"), JSON.stringify(data));
beforeEach(() => {
  e = hookEnv();
  mkdirSync(join(e.home, ".claude", "agents"), { recursive: true });
  for (const f of ["CLAUDE.md", "agents/steward.md", "agents/coder.md"]) writeFileSync(join(e.home, ".claude", f), "x");
  save(snapshot(true));
});
afterEach(() => e.cleanup());

async function run(over: Record<string, unknown>) {
  const input = { hook_event_name: "PermissionRequest", session_id: "s1", cwd: e.project, agent_id: "w1", permission_mode: "default", ...over };
  const proc = Bun.spawn(["bun", CLI, "hook", "permission-request", "--workers-only"], { env: e.env, stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "pipe" });
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return out;
}
const claudeMd = () => ({ agent_type: "steward", tool_name: "Write", tool_input: { file_path: join(e.home, ".claude", "CLAUDE.md"), content: "y" } });

test.each(["default", "acceptEdits", "bypassPermissions", "plan"])("a steward's write in its extraPaths, mode %s: deny, audited to-manager:prompt", async (permission_mode) => {
  expect(await run({ ...claudeMd(), permission_mode })).toBe(DENY);
  expect(e.auditLines().map((l) => JSON.parse(l))).toMatchObject([{ decision: "deny", rule: "to-manager:prompt", role: "worker", tool: "Write" }]);
});

test("a coder's allowed edit in the project and an allowed command: deny", async () => {
  expect(await run({ agent_type: "coder", tool_name: "Edit", tool_input: { file_path: join(e.project, "a.ts") } })).toBe(DENY);
  expect(await run({ agent_type: "coder", tool_name: "Bash", tool_input: { command: "ls" } })).toBe(DENY);
});

test("an unreadable policy file denies; workersAskManager off leaves it to the owner's dialog", async () => {
  save("not a snapshot");
  expect(await run(claudeMd())).toBe(DENY);
  save(snapshot(false));
  expect(await run(claudeMd())).toBe("");
});
