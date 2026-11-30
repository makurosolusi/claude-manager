import { describe, expect, test } from "bun:test";
import { agentCli } from "../src/policy/policy.cli.command.ts";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { handleLifecycle, SESSION_CONTEXT_MAX_CHARS } from "../src/commands/hook.lifecycle.ts";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { MANAGER_IDENTITY_MAX, MANAGER_WATCH_RULE, managerIdentity, WORKER_IDENTITY_MAX, WORKER_WAIT_RULE, workerIdentity } from "../src/policy/policy.identity.ts";
import { parseSnapshot } from "../src/policy/policy.eval.ts";
import { hookEnv, makeSnapshot } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SID = "11111111-2222-4333-8444-555555555555";
const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
const WORKER_TEXT_MAX = 2000;
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-id-proj-")));
const snap = (dir: string) => parseSnapshot(JSON.stringify({ ...makeSnapshot(dir), delegate: { caps: ["edit", "web"], maxTtlMin: 90 } }));
const writeSnap = (dir: string, text = JSON.stringify(snap(dir))) => {
  mkdirSync(ctx.app, { recursive: true });
  writeFileSync(join(ctx.app, "policy.compiled.json"), text);
};
const seedGoal = (cwd: string) => {
  const brain = emptyBrain();
  brain.sections.goal = [{ id: "b1", text: "Ship it", src: "owner", at: "2026-11-28T00:00:00.000Z" }];
  writeBrain(projectKeyOf(cwd), brain, readBrain(projectKeyOf(cwd)).etag);
};
const ctxOf = (out: string) => JSON.parse(out).hookSpecificOutput as { hookEventName: string; additionalContext: string };

describe("workerIdentity", () => {
  test("terminal worker: role, project, manager, compressed cells, report rules", () => {
    const dir = project();
    const text = workerIdentity(snap(dir), { agent_type: "coder", agent_id: "a1", cwd: "/elsewhere" }, { CLAUDE_PROJECT_DIR: dir });
    expect(text).toContain(`You are the coder worker (policy row: coder) in ${dir}.`);
    expect(text).toContain("Your manager: the session that started you. You report to your manager, never to the owner.");
    expect(text).toContain("allow: read,edit · needs your manager: web,push,mcp,control · blocked: shell,secrets");
    expect(text).toContain("don't retry until it says granted");
    expect(text).toContain("Report in at most ~15 lines");
    expect(text.length).toBeLessThan(WORKER_TEXT_MAX);
  });

  test("host child names the host manager; project falls back to cwd", () => {
    const text = workerIdentity(snap("/p"), { agent_type: "coder", cwd: "/work/repo" }, { CLAUDE_MANAGER_HOST_SESSION: SID });
    expect(text).toContain(`Your manager: host manager ${SID}.`);
    expect(text).toContain("in /work/repo.");
  });

  test("a role without its own row, a reserved name or a junk agent_type reads the unknown row", () => {
    const s = snap("/p");
    expect(workerIdentity(s, { agent_type: "nobody" }, {})).toContain("You are the nobody worker (policy row: unknown)");
    expect(workerIdentity(s, { agent_type: "main" }, {})).toContain("(policy row: unknown)");
    expect(workerIdentity(s, { agent_type: "constructor" }, {})).toContain("(policy row: unknown)");
    expect(workerIdentity(s, { agent_type: "a b\n" }, {})).toContain("You are the unknown worker (policy row: unknown)");
  });

  test("no snapshot gives empty text for both builders", () => {
    expect(workerIdentity(null, { agent_type: "coder" }, {})).toBe("");
    expect(managerIdentity(null, {}, {})).toBe("");
  });
});

describe("managerIdentity", () => {
  test("lists every row, the delegation scope and the escalation rule; host managers get grant_worker and list_workers", () => {
    const s = snap("/p");
    const text = managerIdentity(s, { cwd: "/p" }, { CLAUDE_MANAGER_HOST_SESSION: SID });
    expect(text).toContain("You are the manager for /p. Your workers report to you; you report to the owner.");
    for (const row of Object.keys(s.matrix)) expect(text).toContain(`- ${row}: allow: `);
    expect(text).toContain("- coder: allow: read,edit · ask: web,push,mcp,control · blocked: shell,secrets");
    expect(text).toContain("You may delegate: edit,web, for at most 90 min per grant.");
    expect(text).toContain("grant_worker is available");
    expect(text).toContain("list_workers");
    expect(text).toContain("request_policy_change: row, capability, decision");
    expect(text).toContain("Owner-only actions: push, recursive delete. Publish, deploy and release need the owner's decision on timing.");
  });

  test("owner-only actions follow the manager's own row, not main or another row", () => {
    const s = snap("/p");
    s.matrix.manager = { ...s.matrix.main!, push: "allow", delete: "ask" };
    const text = () => managerIdentity(s, { cwd: "/p", agent_type: "manager" }, {});
    expect(text()).toContain("Owner-only actions: recursive delete. Publish, deploy and release need the owner's decision on timing.");
    expect(managerIdentity(s, { cwd: "/p" }, {})).toContain("Owner-only actions: push, recursive delete.");
    s.matrix.manager.delete = "allow";
    expect(text()).not.toContain("Owner-only actions");
    expect(text()).toContain("release need the owner's decision on timing.");
    s.matrix.manager = { ...s.matrix.manager, push: "deny", delete: "deny" };
    expect(text()).toContain("Owner-only actions: push, recursive delete.");
  });

  test("a terminal manager is told to grant with the CLI", () => {
    const text = managerIdentity(snap("/p"), { cwd: "/p" }, {});
    expect(text).toContain(" grant <row> <cap,...> --reason");
    expect(text).not.toContain("grant_worker");
    expect(text).not.toContain("list_workers");
  });

  test("never includes other sessions' overlays", () => {
    const dir = project();
    writeSnap(dir);
    mkdirSync(join(ctx.app, "host", "grants"), { recursive: true });
    writeFileSync(join(ctx.app, "host", "grants", "other-manager.json"), JSON.stringify([{ id: "g1", agentType: "coder", caps: ["shell"], until: "2099-01-01T00:00:00Z", reason: "FOREIGN-GRANT", by: "other-manager", at: "2026-11-29T00:00:00Z" }]));
    const start = handleLifecycle("session-start", { session_id: SID, cwd: dir, agent_type: "manager" }, {}, {});
    const sub = handleLifecycle("subagent-start", { session_id: SID, agent_id: "a1", agent_type: "coder", cwd: dir }, {}, {});
    for (const out of [start, sub]) {
      expect(out).not.toContain("FOREIGN-GRANT");
      expect(out).not.toContain("other-manager");
    }
  });
});

describe("hooks", () => {
  test("subagent-start prints SubagentStart additionalContext; empty without a snapshot", () => {
    const dir = project();
    const input = { session_id: SID, agent_id: "a1", agent_type: "coder", cwd: dir };
    expect(handleLifecycle("subagent-start", input, {}, {})).toBe("");
    writeSnap(dir);
    const out = ctxOf(handleLifecycle("subagent-start", input, {}, {}));
    expect(out.hookEventName).toBe("SubagentStart");
    expect(out.additionalContext).toContain("You are the coder worker");
    expect(handleLifecycle("subagent-start", input, { CLAUDE_MANAGER_BRAIN_RUN: "1" }, {})).toBe("");
  });

  test("session-start: brain summary then the manager identity; a plain main session and subagents get nothing", () => {
    const dir = project();
    seedGoal(dir);
    const manager = { session_id: SID, cwd: dir, agent_type: "manager", source: "startup" };
    const onlyBrain = ctxOf(handleLifecycle("session-start", manager, {}, {})).additionalContext;
    expect(onlyBrain).toContain("- Ship it");
    expect(onlyBrain).not.toContain("You are the manager");
    writeSnap(dir);
    const both = ctxOf(handleLifecycle("session-start", manager, {}, {})).additionalContext;
    expect(both.indexOf("- Ship it")).toBeLessThan(both.indexOf("You are the manager for"));
    expect(both.length).toBeLessThanOrEqual(SESSION_CONTEXT_MAX_CHARS);
    // A plain main session (no manager agent, not host-owned) is not told it is a manager, even with a snapshot.
    expect(handleLifecycle("session-start", { session_id: SID, cwd: dir }, {}, {})).toBe("");
    expect(handleLifecycle("session-start", { session_id: SID, cwd: dir, agent_type: "coder" }, {}, {})).toBe("");
    expect(ctxOf(handleLifecycle("session-start", { session_id: SID, cwd: dir, agent_type: "boss" }, {}, {}, "boss")).additionalContext).toContain("You are the manager for");
    expect(ctxOf(handleLifecycle("session-start", { session_id: SID, cwd: dir }, { CLAUDE_MANAGER_HOST_SESSION: SID }, {})).additionalContext).toContain("You are the manager for");
    expect(handleLifecycle("session-start", { ...manager, agent_id: "a1" }, {}, {})).toBe("");
  });

  test("a corrupt snapshot skips only the identity; the brain summary still appears", () => {
    const dir = project();
    seedGoal(dir);
    writeSnap(dir, "{broken");
    const out = ctxOf(handleLifecycle("session-start", { session_id: SID, cwd: dir, agent_type: "manager" }, {}, {})).additionalContext;
    expect(out).toContain("- Ship it");
    expect(out).not.toContain("You are the manager");
  });

  test("subagent-start through the real entry: identity JSON, exit 0; garbage fails open", async () => {
    const e = hookEnv();
    try {
      const spawn = async (stdin: string) => {
        const proc = Bun.spawn([process.execPath, CLI, "hook", "subagent-start"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
        const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        return { stdout, stderr, code };
      };
      const ok = await spawn(JSON.stringify({ session_id: SID, agent_id: "a1", agent_type: "coder", cwd: e.project }));
      expect(ok.code).toBe(0);
      expect(ctxOf(ok.stdout).additionalContext).toContain("You report to your manager, never to the owner.");
      const bad = await spawn("{not json");
      expect([bad.stdout, bad.code]).toEqual(["", 0]);
      expect(bad.stderr).toContain("failed");
    } finally {
      e.cleanup();
    }
  });
});

describe("heartbeat rules (v2.1.0)", () => {
  test("worker: the 2-minute wait rule, within its budget", () => {
    const text = workerIdentity(snap("/p"), { agent_type: "coder" }, {});
    expect(text).toContain("Never wait on an external condition (build, file, service, sleep loop) for more than 2 minutes; report back instead.");
    expect(text.endsWith(WORKER_WAIT_RULE)).toBe(true);
    expect(text.length).toBeLessThanOrEqual(WORKER_IDENTITY_MAX);
  });

  test("manager: time cap, quiet-worker notice and the CronCreate fallback survive a long matrix", () => {
    const s = snap("/p");
    for (let i = 0; i < 80; i++) s.matrix[`role-${i}`] = s.matrix.coder!;
    const text = managerIdentity(s, { cwd: "/p" }, {});
    expect(text.length).toBeLessThanOrEqual(MANAGER_IDENTITY_MAX);
    expect(text).toContain(MANAGER_WATCH_RULE);
    expect(text).toContain(`\`${agentCli()} workers status --json\``);
    expect(MANAGER_WATCH_RULE).toContain("Give every brief a time cap ('stop and report after N min'). claude-manager tells you when a worker goes quiet.");
    expect(MANAGER_WATCH_RULE).toContain("schedule a one-shot check in 10 min (CronCreate)");
  });
});
