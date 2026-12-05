import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { handlePermission, permissionOutput, relayTimeoutMs, timeoutMinOf } from "../src/commands/hook.permission.ts";
import { hostCall } from "../src/host/host.client.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { hookEnv } from "./hook.fixture.ts";
import { sockIn } from "./test.platform.ts";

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
  const path = sockIn(dir, "h.sock");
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
    const downDir = mkdtempSync(join(tmpdir(), "hp-"));
    roots.push(downDir);
    const down = sockIn(downDir, "none.sock");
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
