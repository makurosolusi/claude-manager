import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { changeSetting } from "../src/control/config.change.ts";
import { checkValues, runOp } from "../src/control/control.run.ts";
import { findOp } from "../src/control/ops.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { MIN, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The identity layers around `managers approve|deny`: the hook refuses a subagent, the route refuses a call with no manager
// session, the setting is the owner's, and a prompt raised while asleep waits for the manager unless the owner turned the switch off.

const home = useTempHome();
const CMD = "claude-manager managers approve ap-1 --reason 'a reason that is long enough'";
const hook = (over: HookInput, snap: PolicySnapshot = snapshotFor("off")) => decide({ cwd: home.home, ...over }, snap, nodePolicyFs, {}, new Date());
const bash = (command: string, who: HookInput = {}) => hook({ tool_name: "Bash", tool_input: { command }, ...who });
const WORKER = { agent_id: "ag1", agent_type: "coder" };

describe("the hook: only the main thread answers", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    test(`a subagent's approve or deny is denied with protection ${protect}`, () => {
      for (const command of [CMD, CMD.replace("approve", "deny"), `bun src/cli.ts managers approve x --reason y`, `sudo env X=1 claude-manager managers deny x --reason y`,
        "claude-manager app change managers.approve --id x --reason y", "echo hi && claude-manager managers approve x --reason y"]) {
        expect(hook({ tool_name: "Bash", tool_input: { command }, ...WORKER }, snapshotFor(protect))).toMatchObject({ decision: "deny", rule: "worker:answer-approval" });
      }
      expect(hook({ tool_name: "mcp__cm__app_change", tool_input: { op: "managers.approve", input: { id: "x" } }, ...WORKER }, snapshotFor(protect)).rule).toBe("worker:answer-approval");
    });
  }

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`a subagent's desktop yes is denied with protection ${protect}, the manager's own is not`, () => {
      const yes = `claude-manager desktop yes --why "the owner asked for it"`;
      writeFileSync(join(home.home, "close.sh"), `#!/bin/sh\n${yes}\n`);
      writeFileSync(join(home.home, "outer.sh"), "bash close.sh\n");
      writeFileSync(join(home.home, "plain.sh"), "echo desktop yes\nbash plain.sh\n");
      for (const command of [yes, `claude-manager desktop --why "the owner asked for it" yes`, `bun src/cli.ts desktop yes --why x`, `npx -y ${yes}`, `bunx claude-manager@latest desktop yes --why x`, `bun x ${yes}`, `npx -c '${yes}'`, `bash -c '${yes}'`,
        `echo hi && ${yes}`, "bash close.sh", "sh ./close.sh", "./close.sh", ". close.sh", "bash -o errexit close.sh", "bash outer.sh", `cd / && bash ${join(home.home, "close.sh")}`, `cd sub && bash ../close.sh`,
        `cat > new.sh <<'EOF'\n${yes}\nEOF\nbash new.sh`, `echo '${yes}' > new.sh && sh new.sh`]) {
        expect([command, hook({ tool_name: "Bash", tool_input: { command }, ...WORKER }, snapshotFor(protect)).rule]).toEqual([command, "worker:answer-approval"]);
      }
      expect(hook({ tool_name: "Bash", tool_input: { command: yes } }, snapshotFor(protect)).rule).not.toBe("worker:answer-approval");
      for (const command of ["claude-manager desktop type yes --snap s1", "claude-manager desktop --snap s1 type yes", `claude-manager desktop do 'click "yes"'`, "claude-manager desktop wait", "bash plain.sh", "bash missing.sh"]) {
        expect([command, hook({ tool_name: "Bash", tool_input: { command }, ...WORKER }, snapshotFor(protect)).rule]).not.toEqual([command, "worker:answer-approval"]);
      }
    });
  }

  test("a subagent can't go round through the host socket", () => {
    expect(bash("printf x | nc -U ~/.claude-manager/host/host.sock", WORKER).rule).toBe("worker:answer-approval");
  });

  test("a subagent can't start the CLI through a package runner", () => {
    for (const command of ["bun x claude-manager managers approve x --reason y", "bunx claude-manager@latest managers deny x --reason y", "npx -y claude-manager managers approve x --reason y",
      "pnpm dlx claude-manager managers approve x --reason y", "pnpm exec claude-manager managers approve x --reason y", "npm exec -- claude-manager managers approve x --reason y",
      "yarn dlx claude-manager managers deny x --reason y", "npx claude-manager app change managers.approve --id x --reason y"]) {
      expect([command, bash(command, WORKER).rule]).toEqual([command, "worker:answer-approval"]);
    }
    expect(bash("bun x prettier --write src", WORKER).rule).not.toBe("worker:answer-approval");
  });

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`runner option and value forms are denied for a subagent with protection ${protect}`, () => {
      const ans = "claude-manager managers approve x --reason y";
      for (const command of [`pnpm --silent dlx ${ans}`, `pnpm -C . dlx ${ans}`, `npm --prefix . exec ${ans}`, `npm exec -p claude-manager -- ${ans}`,
        `npx -c "${ans}"`, `npx --call '${ans}'`, `npm exec -c "${ans}"`, `pnpm dlx -c "${ans}"`, `pnpm dlx --call "${ans}"`, `bunx -p claude-manager ${ans}`,
        `npx --package claude-manager ${ans}`, `bun ${ans}`, `yarn exec ${ans}`, `pnpm ${ans}`, `yarn dlx -p claude-manager ${ans}`, `npx -y -p claude-manager@latest ${ans.replace("approve", "deny")}`,
        `npx -c "claude-manager app change managers.deny --id x --reason y"`]) {
        expect([command, hook({ tool_name: "Bash", tool_input: { command }, ...WORKER }, snapshotFor(protect)).rule]).toEqual([command, "worker:answer-approval"]);
      }
      expect(bash("npx -c 'echo hi'", WORKER).rule).not.toBe("worker:answer-approval");
      expect(bash("pnpm --silent install", WORKER).rule).not.toBe("worker:answer-approval");
    });
  }

  test("a CLI bound to a variable or alias is denied for a subagent when protection is off (with it on, it already asks)", () => {
    const command = "$c='claude-manager'; & $c managers approve x --reason y";
    expect(hook({ tool_name: "PowerShell", tool_input: { command }, ...WORKER }, snapshotFor("off")).rule).toBe("worker:answer-approval");
    expect(hook({ tool_name: "PowerShell", tool_input: { command }, ...WORKER }, snapshotFor("ask")).rule).not.toBe("worker:answer-approval");
    expect(bash("Set-Alias cm claude-manager", WORKER).rule).toBe("worker:answer-approval");
  });

  test("a script handed to a shell is judged as typed directly; text for a file or a commit is not", () => {
    const ans = "claude-manager managers approve x --reason y";
    const fed = (to: string, body = CMD) => `${to} <<'E'\n${body}\nE`;
    for (const command of [fed("bash"), fed("sh -s", CMD.replace("approve", "deny")), `bash <<< '${ans}'`, `trap '${ans}' EXIT`, `find . -maxdepth 0 -exec ${ans} \\;`]) {
      expect([command, bash(command, WORKER).rule]).toEqual([command, "worker:answer-approval"]);
    }
    for (const command of [fed("cat > x.md"), fed("git commit -F -"), fed("bash", "bun test\ngit status\nclaude-manager managers list")]) {
      expect([command, bash(command, WORKER).rule]).not.toEqual([command, "worker:answer-approval"]);
    }
  });

  test("the main thread is not stopped by this rule, and a worker's other claude-manager calls are not either", () => {
    expect(bash(CMD).rule).not.toBe("worker:answer-approval");
    expect(bash("claude-manager managers list", WORKER).rule).not.toBe("worker:answer-approval");
    expect(bash("claude-manager managers approvals", WORKER).rule).not.toBe("worker:answer-approval");
    expect(hook({ tool_name: "mcp__cm__app_change", tool_input: { op: "managers.approve" } }).rule).not.toBe("worker:answer-approval");
  });
});

describe("the op, the route and the setting", () => {
  let db: Database;
  beforeEach(() => { db = openDb(); });
  afterEach(() => db.close());

  test("--reason is required, and the id", () => {
    for (const id of ["managers.approve", "managers.deny"]) {
      const op = findOp(id)!;
      expect(() => checkValues(op, { id: "ap-1" })).toThrow(/reason is required/);
      expect(() => checkValues(op, { reason: "why" })).toThrow(/<id> is required/);
      expect(checkValues(op, { id: "ap-1", reason: "why" })).toEqual({ id: "ap-1", reason: "why" });
    }
    expect(() => checkValues(findOp("managers.approve")!, { id: "a", reason: "r", risk: "extreme" })).toThrow(/one of/);
  });

  test("the owner's terminal (no manager session) is refused by the route, not sent to the host as an owner answer", async () => {
    const owner = { agent: false, id: null, by: "cli" };
    const err = await runOp(findOp("managers.approve")!, { id: "ap-1", reason: "long enough reason" }, { db, caller: owner }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).message).toContain("Only a manager session answers here");
  });

  test("managerApprovalGraceMin is owner-only and takes 1 to 10", async () => {
    const owner = { agent: false, id: null, by: "cli" };
    await expect(changeSetting("managerApprovalGraceMin", { value: 5 }, { db, caller: { agent: true, id: "m1", by: "manager:m1" }, dryRun: true })).rejects.toThrow("owner-only");
    for (const value of [0, 11, 1.5]) await expect(changeSetting("managerApprovalGraceMin", { value }, { db, caller: owner, dryRun: true })).rejects.toThrow();
    await changeSetting("managerApprovalGraceMin", { value: 10 }, { db, caller: owner, dryRun: false });
    expect(JSON.parse(await Bun.file(join(home.app, "config.json")).text()).managerApprovalGraceMin).toBe(10);
  });

  test("an agent can't set managerApprovals; the owner can", async () => {
    const agent = { agent: true, id: "m1", by: "manager:m1" };
    await expect(changeSetting("managerApprovals", { value: false }, { db, caller: agent, dryRun: true })).rejects.toThrow("owner-only");
    await expect(changeSetting("managerApprovals", { value: "bogus" }, { db, caller: { agent: false, id: null, by: "cli" }, dryRun: true })).rejects.toThrow();
    await changeSetting("managerApprovals", { value: false }, { db, caller: { agent: false, id: null, by: "cli" }, dryRun: false });
    expect(JSON.parse(await Bun.file(join(home.app, "config.json")).text()).managerApprovals).toBe(false);
  });
});

describe("a worker's prompt while the owner sleeps", () => {
  afterEach(async () => { await Promise.all(regs.splice(0).map((r) => r.stopAll())); });
  const run = async (managerApprovals: boolean) => {
    mkdirSync(home.app, { recursive: true });
    writeFileSync(join(home.app, "config.json"), JSON.stringify({ managerApprovals }));
    const cwd = projectIn(home.home, "proj");
    const fixture = join(home.home, "worker-prompt.jsonl");
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_a", name: "Agent", input: { subagent_type: "coder", run_in_background: true, description: "d", prompt: "p" } }] } },
      { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "async_launched agentId: ag1", is_error: false }] } },
      { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, agent_id: "ag1", tool_use_id: "toolu_b" } },
      { __cue: "wait_control_response", request_id: "p1", expect: "deny" },
      { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n"));
    const sleep = { since: new Date(T0).toISOString(), until: new Date(T0 + 8 * 60 * MIN).toISOString(), projectDir: cwd, maxContinues: 5 };
    const s = setup({ fixture, snapshot: snapshotFor("ask", {}, { sleep }) });
    await s.reg.start({ cwd, prompt: "go" });
    return s;
  };

  test("off: denied at once, as before", async () => {
    const s = await run(false);
    await s.turnEnd();
    expect(s.events.find((e) => e.type === "resolved")).toMatchObject({ decision: "away", by: "away" });
  });

  test("managerApprovals on: filed and left for the manager", async () => {
    const s = await run(true);
    const a = await s.approval();
    expect(a).toMatchObject({ status: "pending", agentId: "ag1" });
    s.approvals.answer(a.id, "loopback", "deny", { message: "no" });
    await s.turnEnd();
  });
});
