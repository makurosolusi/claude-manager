import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { awayDecision, type Approval } from "../src/host/approvals.ts";
import { sleepSpawnSettings } from "../src/host/host.sleep.ts";
import { nodesDir } from "../src/nodes/nodes.paths.ts";
import { nodesCommand } from "../src/nodes/nodes.command.ts";
import { isUnattended, joinRole, readRole, roleFile } from "../src/nodes/nodes.role.ts";
import { SLEEP_UNATTENDED_DENY } from "../src/policy/policy.sleep.constants.ts";
import { sleepCommand } from "../src/commands/sleep.command.ts";
import { hookEnv } from "./hook.fixture.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A machine with a node role record is unattended: its managers' prompts are decided at once, sleep mode or not.

useTempHome();

const NOW = new Date("2026-12-11T22:00:00.000Z"); // test-only fake clock
const approval = { id: "a1", managerId: "m1", tool: "AskUserQuestion", kind: "question", input: {} } as unknown as Approval;
const nodeCmd = async (...args: string[]) => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await nodesCommand.run(args);
    return { code, out: log.mock.calls.map((c) => String(c[0])).join("\n") };
  } finally {
    log.mockRestore();
  }
};

describe("role flag", () => {
  test("nodes join stores unattended: true; a rejoin keeps what the owner set", () => {
    joinRole("noc-1", { id: "lap", name: "laptop" }, 1);
    expect(JSON.parse(readFileSync(roleFile(), "utf8")).unattended).toBe(true);
    writeFileSync(roleFile(), JSON.stringify({ ...readRole(), unattended: false }));
    joinRole("noc-1", { id: "phone", name: "phone" }, 2);
    expect(readRole()!.unattended).toBe(false);
  });
  test("a corrupt role.json still counts as unattended", () => {
    mkdirSync(join(nodesDir(), ""), { recursive: true });
    writeFileSync(roleFile(), "{not json");
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(isUnattended()).toBe(true);
    } finally {
      err.mockRestore();
    }
  });
  test("a record without the flag counts as unattended; a machine without a role never does", () => {
    expect(isUnattended()).toBe(false);
    writeRole("noc-1");
    expect(readRole()!.unattended).toBeUndefined();
    expect(isUnattended()).toBe(true);
  });
});

describe("approvals and spawn settings", () => {
  test("denies at once with no sleep and no snapshot, telling the manager to decide, queue and report blockers", () => {
    expect(awayDecision(approval, null, "/proj", NOW)).toBeNull();
    writeRole("noc-1");
    const d = awayDecision(approval, null, "/proj", NOW)!;
    expect(d).toMatchObject({ decision: "deny", by: "away", message: SLEEP_UNATTENDED_DENY });
    expect(d.message).toContain("nodes report --kind blocker");
    expect(awayDecision(approval, snapshotFor("ask"), "/proj", NOW)!.decision).toBe("deny");
  });
  test("attended on makes it ask again, attended off denies again", async () => {
    writeRole("noc-1");
    expect((await nodeCmd("attended", "on")).out).toContain("Attended");
    expect(readRole()!.unattended).toBe(false);
    expect(awayDecision(approval, null, "/proj", NOW)).toBeNull();
    expect((await nodeCmd("attended", "off")).out).toContain("Unattended");
    expect(awayDecision(approval, null, "/proj", NOW)!.decision).toBe("deny");
  });
  test("spawn settings: the deny key and the AskUserQuestion guard only, awake or without a policy", () => {
    const bin = "/opt/cm/claude-manager"; // test-only
    expect(sleepSpawnSettings(null, "/p", NOW, () => {}, bin, false)).toBeNull();
    const s = sleepSpawnSettings(snapshotFor("ask"), "/p", NOW, () => {}, bin, true)!;
    expect(s.permissions).toEqual({ denyInsteadOfPrompting: true });
    expect(Object.keys(s.hooks)).toEqual(["PreToolUse"]);
    expect(s.hooks.PreToolUse![0]!.matcher).toBe("^AskUserQuestion$");
  });
});

describe("attended command", () => {
  test("owner only, and only on a node, only on or off", async () => {
    await expect(nodeCmd("attended", "on")).rejects.toThrow(/not a node/);
    writeRole("noc-1");
    await expect(nodeCmd("attended", "maybe")).rejects.toThrow(/expected "on" or "off"/);
    process.env.CLAUDECODE = "1";
    await expect(nodeCmd("attended", "on")).rejects.toThrow(/owner-only/);
    expect(readRole()!.unattended).toBeUndefined();
  });
  test("sleep status and sleep off say the node stays unattended", async () => {
    writeRole("noc-1");
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await sleepCommand.run(["status"]);
      await sleepCommand.run(["off"]);
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines.filter((l) => l === "node is unattended; prompts are decided by managers")).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });
});

describe("AskUserQuestion hook", () => {
  const CLI = join(import.meta.dir, "../src/cli.ts");
  const call = async (env: Record<string, string>, stdin: string) => {
    const proc = Bun.spawn(["bun", CLI, "hook", "sleep"], { env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return stdout;
  };
  test("a host manager on an unattended node is denied with no sleep; without the host session or the role it is not", async () => {
    const e = hookEnv();
    try {
      const ev = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", session_id: "s1", cwd: e.project });
      const host = { ...e.env, CLAUDE_MANAGER_HOST_SESSION: "m1" };
      expect(await call(host, ev)).toBe("");
      mkdirSync(join(e.app, "nodes"), { recursive: true });
      writeFileSync(join(e.app, "nodes", "role.json"), JSON.stringify({ role: "node", nodeName: "n", protocol: 1, principals: [{ id: "p", name: "p", addedAt: 1 }] }));
      const out = JSON.parse(await call(host, ev)).hookSpecificOutput;
      expect(out).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: SLEEP_UNATTENDED_DENY });
      expect(await call(e.env, ev)).toBe("");
      expect(e.auditLines().map((l) => JSON.parse(l).rule)).toEqual(["unattended:ask-user"]);
    } finally {
      e.cleanup();
    }
  });
});
