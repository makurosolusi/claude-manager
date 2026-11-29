import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HOOK_STDIN_MAX_BYTES } from "../src/commands/hook.command.ts";
import { handlePermission, permissionOutput, relayTimeoutMs, timeoutMinOf } from "../src/commands/hook.permission.ts";
import { WORKER_PROMPT_DENY } from "../src/host/worker.deny.ts";
import { hostCall } from "../src/host/host.client.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { hookEnv } from "./hook.fixture.ts";

const MID = "aaaaaaaa-0000-4000-8000-0000000000cc"; // test-only
const ENV = { CLAUDE_MANAGER_HOST_SESSION: MID };
const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
const INPUT = { hook_event_name: "PermissionRequest", session_id: MID, tool_name: "Bash", tool_input: { command: "touch x" }, agent_id: "w1" };

const roots: string[] = [];
const servers: Array<{ stop(): void }> = [];
afterAll(() => {
  for (const s of servers) s.stop();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A real `serveHost` on a temp socket whose `approval.request` stub answers `reply`. */
function fakeHost(reply: (args: Record<string, unknown>) => unknown) {
  const dir = mkdtempSync(join(tmpdir(), "hp-"));
  roots.push(dir);
  const path = join(dir, "h.sock");
  const seen: unknown[] = [];
  const handlers = { "approval.request": (args: Record<string, unknown>) => (seen.push(args), reply(args)) } as unknown as HostHandlers;
  servers.push(serveHost({ handlers, path, log: () => {} }));
  return { path, seen };
}

describe("permission relay", () => {
  test("allow and deny answers become the documented PermissionRequest output", async () => {
    const allow = fakeHost((a) => ({ behavior: "allow", updatedInput: a.input }));
    const out = await handlePermission(INPUT, ENV, 2000, hostCall, allow.path);
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", updatedInput: { command: "touch x" } } } });
    expect(allow.seen).toEqual([{ sessionId: MID, toolName: "Bash", input: { command: "touch x" }, agentId: "w1" }]);
    const deny = fakeHost(() => ({ behavior: "deny", message: "The owner denied this request." }));
    expect(JSON.parse(await handlePermission(INPUT, ENV, 2000, hostCall, deny.path))).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "The owner denied this request." } },
    });
  });

  test("host down, an error reply or a timeout throw (the hook prints nothing); odd answers never allow", async () => {
    const down = join(mkdtempSync(join(tmpdir(), "hp-")), "none.sock");
    roots.push(join(down, ".."));
    await expect(handlePermission(INPUT, ENV, 2000, hostCall, down)).rejects.toThrow("not running");
    const err = fakeHost(() => {
      throw new Error("boom");
    });
    await expect(handlePermission(INPUT, ENV, 2000, hostCall, err.path)).rejects.toThrow();
    const slow = fakeHost(() => new Promise(() => {}));
    await expect(handlePermission(INPUT, ENV, 100, hostCall, slow.path)).rejects.toThrow("did not answer");
    for (const odd of [null, {}, { behavior: "allow" }, { behavior: "deny" }, { behavior: "maybe", message: "x" }]) expect(permissionOutput(odd)).toBe("");
  });

  test("not a host child: no call, no output", async () => {
    let called = false;
    expect(await handlePermission(INPUT, {}, 2000, async () => ((called = true), { behavior: "allow", updatedInput: {} }))).toBe("");
    expect(called).toBe(false);
  });

  test("timeout = approvalTimeoutMin x 60 s + 60 s, from --timeout-min", () => {
    expect(relayTimeoutMs(timeoutMinOf(["--timeout-min", "5"]))).toBe(360_000);
    expect(relayTimeoutMs(timeoutMinOf(["--timeout-min", "0"]))).toBe(60_000);
    expect(timeoutMinOf([])).toBe(60);
    expect(timeoutMinOf(["--timeout-min", "-3"])).toBe(60);
  });

  test("the CLI with the host down prints nothing and exits 0", async () => {
    const e = hookEnv(false);
    try {
      const proc = Bun.spawn(["bun", CLI, "hook", "permission-request", "--timeout-min", "1"], {
        env: { ...e.env, ...ENV }, stdin: new Blob([JSON.stringify(INPUT)]), stdout: "pipe", stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect({ out, code }).toEqual({ out: "", code: 0 });
      expect(err).toContain("the dialog decides");
    } finally {
      e.cleanup();
    }
  });
});

describe("--workers-only (the installed hook)", () => {
  const DENY = permissionOutput({ behavior: "deny", message: WORKER_PROMPT_DENY });
  async function run(stdin: string, askManager?: boolean) {
    const e = hookEnv();
    try {
      if (askManager !== undefined) {
        const path = join(e.app, "policy.compiled.json");
        writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), workersAskManager: askManager }));
      }
      const proc = Bun.spawn(["bun", CLI, "hook", "permission-request", "--workers-only"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
      const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      return { out, code };
    } finally {
      e.cleanup();
    }
  }
  const big = JSON.stringify({ ...INPUT, tool_input: { content: "x".repeat(HOOK_STDIN_MAX_BYTES) } });

  test("workersAskManager on: a worker's prompt, an oversized input and an unreadable one are denied", async () => {
    expect(await run(JSON.stringify(INPUT))).toEqual({ out: DENY, code: 0 });
    expect(await run(big)).toEqual({ out: DENY, code: 0 });
    expect(await run("{not json")).toEqual({ out: DENY, code: 0 });
    expect(await run(JSON.stringify({ ...INPUT, agent_id: undefined }))).toEqual({ out: "", code: 0 }); // main: the dialog decides
  });

  test("workersAskManager off: prints nothing, so the owner's dialog decides", async () => {
    expect(await run(JSON.stringify(INPUT), false)).toEqual({ out: "", code: 0 });
    expect(await run(big, false)).toEqual({ out: "", code: 0 });
  });
});
