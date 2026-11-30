import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { grantCommand } from "../src/commands/grant.command.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import { saveConfig } from "../src/config/config.store.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { isHostControl } from "../src/policy/policy.bash.host.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { readOverlays } from "../src/policy/policy.overlays.ts";
import { baseConfig, policyConfig, snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// `claude-manager grant`: an interactive manager grants this session's workers, with grant_worker's rules.
useTempHome();
const SID = "11111111-2222-4333-8444-555555555555"; // test-only
const GRANT = ["coder", "shell", "--reason", "run the test suite for the brief", "--risk", "low", "--reversible", "yes", "--ttl", "30"];
const saved = process.env.CLAUDE_CODE_SESSION_ID;
let log: ReturnType<typeof spyOn>;
beforeEach(async () => {
  process.env.CLAUDE_CODE_SESSION_ID = SID;
  log = spyOn(console, "log").mockImplementation(() => {});
  await saveConfig({ ...baseConfig(), policy: policyConfig("balanced") });
});
afterEach(() => {
  log.mockRestore();
  if (saved === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
  else process.env.CLAUDE_CODE_SESSION_ID = saved;
});
const snap = () => snapshotFor("balanced", { coder: { shell: "ask" } }, { delegate: { caps: ["shell", "web"], maxTtlMin: 60 } });
const workerLs = () => decide({ session_id: SID, agent_id: "a1", agent_type: "coder", tool_name: "Bash", tool_input: { command: "ls" } }, snap(), nodePolicyFs, {});
const refused = async (args: string[]) => {
  try {
    await grantCommand.run(args);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error(`grant ${args.join(" ")} was not refused`);
};

describe("claude-manager grant", () => {
  test("writes a session overlay that lifts this session's worker, and records the decision", async () => {
    expect(workerLs().decision).not.toBe("allow");
    expect(await grantCommand.run(GRANT)).toBe(0);
    const [o] = readOverlays(nodePolicyFs);
    expect(o).toMatchObject({ row: "coder", cap: "shell", by: `manager:${SID}`, reason: "run the test suite for the brief" });
    expect(workerLs()).toMatchObject({ decision: "allow", rule: `overlay:${o!.id}` });
    const [rec] = readDecisions().items;
    expect(rec).toMatchObject({ decision: "granted", worker: "coder", sessionId: SID, grant: { caps: ["shell"], ttlMin: 30, overlayId: o!.id } });
    expect(String(log.mock.calls.at(-1)?.[0])).toContain("Recorded for the owner.");
  });

  test("revoke removes it and the worker is no longer lifted; list shows only this session's", async () => {
    await grantCommand.run(GRANT);
    const id = readOverlays(nodePolicyFs)[0]!.id;
    expect(await grantCommand.run(["list"])).toBe(0);
    expect(String(log.mock.calls.at(-1)?.[0])).toContain(`${id}  coder.shell`);
    expect(await grantCommand.run(["revoke", id])).toBe(0);
    expect(readOverlays(nodePolicyFs)).toEqual([]);
    expect(workerLs().decision).not.toBe("allow");
    process.env.CLAUDE_CODE_SESSION_ID = "other-session";
    await grantCommand.run(GRANT);
    process.env.CLAUDE_CODE_SESSION_ID = SID;
    expect(await refused(["revoke", readOverlays(nodePolicyFs)[0]!.id])).toContain("not found in this session");
  });

  test("out of scope, too long, a main-session row, no session or a short reason: refused, nothing written", async () => {
    expect(await refused(["coder", "push", ...GRANT.slice(2)])).toContain("push is outside the delegated scope");
    expect(await refused([...GRANT.slice(0, -1), "721"])).toContain("720-minute limit");
    for (const row of ["main", "manager"]) expect(await refused([row, "shell", ...GRANT.slice(2)])).toContain("is a main-session row");
    expect(await refused(["coder", "shell", "--reason", "short", "--risk", "low", "--reversible", "yes"])).toContain("at least 10 characters");
    delete process.env.CLAUDE_CODE_SESSION_ID;
    expect(await refused(GRANT)).toContain("CLAUDE_CODE_SESSION_ID");
    expect(readOverlays(nodePolicyFs)).toEqual([]);
    expect(readDecisions().items).toEqual([]);
  });

  test("an owner Deny is never lifted by a grant", async () => {
    await grantCommand.run(GRANT);
    const denied = snapshotFor("balanced", { coder: { shell: "deny" } }, { delegate: { caps: ["shell"], maxTtlMin: 60 } });
    const r = decide({ session_id: SID, agent_id: "a1", agent_type: "coder", tool_name: "Bash", tool_input: { command: "ls" } }, denied, nodePolicyFs, {});
    expect(r.decision).toBe("deny");
  });

  test("policy classification: main may grant; a worker's grant is control, its grant list is not", () => {
    const cmd = "claude-manager grant coder shell --reason x --risk low --reversible yes";
    expect(isHostControl(cmd)).toBe(false);
    expect(isHostControl(cmd, true)).toBe(true);
    expect(isHostControl("claude-manager grant revoke g1", true)).toBe(true);
    expect(isHostControl("bun src/cli.ts grant coder shell", true)).toBe(true);
    expect(isHostControl("claude-manager grant list", true)).toBe(false);
  });

  test("r151: the session id set inline is control, for main too", () => {
    const g = "claude-manager grant coder shell --reason xxxxxxxxxx --risk low --reversible yes";
    expect(isHostControl(`CLAUDE_CODE_SESSION_ID=other ${g}`)).toBe(true);
    expect(isHostControl(`export claude_code_session_id=other; ${g}`)).toBe(true);
    expect(isHostControl(`env CLAUDE_CODE_SESSION_ID=other ${g}`)).toBe(true);
  });

  test("r151: source-run forms: src/cli with no extension, and cd into src then bun cli.ts", () => {
    const root = join(import.meta.dir, ".."); // test-only: this checkout
    for (const cmd of ["bun src/cli grant coder shell", "bun src/cli.js grant coder shell", "cd src && bun cli.ts grant coder shell", "cd src && bun cli grant coder shell", `cd ${root}/src; bun cli.ts grant coder shell`]) {
      expect(isHostControl(cmd, true, root)).toBe(true);
    }
    expect(isHostControl("bun cli.ts grant coder shell", true, join(root, "src"))).toBe(true);
    expect(isHostControl("cd src && bun cli.ts grant coder shell", true, "/tmp")).toBe(false); // another project's cli.ts
    expect(isHostControl("cd src && bun cli.ts doctor", true, root)).toBe(false); // read-only
  });

  test("r151: a host manager never grants the row it runs as", async () => {
    mkdirSync(dirname(hostStatePath()), { recursive: true });
    writeFileSync(hostStatePath(), JSON.stringify({ version: 1, managers: [{ id: "h1", cwd: "/tmp", agent: "coder" }], pins: {} }));
    process.env.CLAUDE_MANAGER_HOST_SESSION = "h1";
    try {
      expect(await refused(GRANT)).toContain("the row this manager runs as");
    } finally {
      delete process.env.CLAUDE_MANAGER_HOST_SESSION;
    }
  });
});
