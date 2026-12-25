import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { argvHash, type Permit } from "../src/toolbox/toolbox.permit.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
let env: ReturnType<typeof hookEnv>;
afterEach(() => env.cleanup());

function setup(protect: "off" | "ask", matrix = {}) {
  env = hookEnv(true, { protect, matrix: { main: {}, unknown: {}, ...matrix } });
  const dir = join(env.app, "toolbox", "t1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "history.jsonl"), `${JSON.stringify({ event: "created", id: "t1", version: 1, sha256: "a".repeat(64), reach: { project: "read", network: false, hosts: [], secrets: [] } })}\n`);
}

const hook = (command: string, over: Record<string, unknown> = {}, extra: Record<string, string> = {}) =>
  runHookProc([process.execPath, CLI], { ...env.env, ...extra }, JSON.stringify({ session_id: "s1", cwd: env.project, tool_name: "Bash", tool_input: { command }, ...over }));

const permits = (): Permit[] => {
  const dir = join(env.app, "toolbox", ".permits");
  return existsSync(dir) ? readdirSync(dir).map((n) => JSON.parse(readFileSync(join(dir, n), "utf8"))) : [];
};

test("an allowed run leaves one permit with the caller and what was judged, protection off too", async () => {
  setup("off");
  const out = await hook("claude-manager tools run t1 -- 'a b'", { agent_id: "a1", agent_type: "coder" }, { CLAUDE_MANAGER_HOST_SESSION: "m1" });
  expect(out.stdout).toBe("");
  expect(permits()).toEqual([{
    v: 1, session: "s1", managerId: "m1", agentId: "a1", agentType: "coder", cwd: env.project, verb: "run", id: "t1", version: 1, sha256: "a".repeat(64),
    reach: { project: "read", network: false, hosts: [], secrets: [] }, argvHash: argvHash(["run", "t1", "--", "a b"]), at: expect.any(String),
  }]);
});

test("a project's own toolsmith gets no permit to propose", async () => {
  setup("off");
  const agents = join(env.project, ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "toolsmith.md"), "---\nname: toolsmith\n---\nok\n");
  const out = await hook("claude-manager tools propose /tmp/x --why y", { agent_id: "a1", agent_type: "toolsmith" });
  expect(out.stdout).toContain("defines a toolsmith of its own");
  expect(permits()).toEqual([]);
});

test("an ask writes one too; the main session is its own manager", async () => {
  setup("off", { main: { read: "ask" } });
  const out = await hook("claude-manager tools run t1 --");
  expect(out.stdout).toContain('"permissionDecision":"ask"');
  expect(permits().map((p) => [p.managerId, p.agentId, p.asked])).toEqual([["s1", undefined, true]]);
});

test("an asked permit is dropped at the same agent's next shell call, not by reads or another agent", async () => {
  setup("off", { coder: { read: "ask" } });
  const coder = { agent_id: "a1", agent_type: "coder" };
  await hook("claude-manager tools run t1 --", coder);
  const read = { tool_name: "Read", tool_input: { file_path: join(env.project, "x") }, ...coder };
  await Promise.all([hook("", read), hook("", read)]);
  await hook("ls", { agent_id: "a2", agent_type: "coder" });
  await hook("ls", { session_id: "s2", ...coder });
  expect(permits().map((p) => [p.agentId, p.asked])).toEqual([["a1", true]]);
  await hook("bun refused.ts", coder);
  expect(permits()).toEqual([]);
});

test("a permit on allow stays until claimed", async () => {
  setup("off", { coder: { read: "allow" } });
  const coder = { agent_id: "a1", agent_type: "coder" };
  await hook("claude-manager tools run t1 --", coder);
  await hook("ls", coder);
  expect(permits().map((p) => [p.verb, p.asked])).toEqual([["run", undefined]]);
});

test("no permit for a deny, a free verb, another command or a broken input", async () => {
  setup("off", { main: { read: "deny" } });
  expect((await hook("claude-manager tools run t1 --")).stdout).toContain('"deny"');
  await hook("claude-manager tools run t1 -- | head");
  await hook("claude-manager tools list");
  await hook("ls");
  await runHookProc([process.execPath, CLI], env.env, "not json");
  expect(permits()).toEqual([]);
});

test("a check that crashes writes none", async () => {
  setup("ask");
  // A history that cannot be read is refused, never permitted.
  mkdirSync(join(env.app, "toolbox", "t2", "history.jsonl"), { recursive: true });
  await hook("claude-manager tools run t2 --");
  expect(permits()).toEqual([]);
});

test("a permit that cannot be written stays silent for the agent", async () => {
  setup("off");
  writeFileSync(join(env.app, "toolbox", ".permits"), "not a folder");
  const out = await hook("claude-manager tools run t1 --");
  expect([out.code, out.stdout]).toEqual([0, ""]);
});
