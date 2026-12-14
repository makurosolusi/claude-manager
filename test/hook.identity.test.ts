import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { handleLifecycle } from "../src/commands/hook.lifecycle.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { MANAGER_IDENTITY_MAX, managerIdentity, WORKER_IDENTITY_MAX, workerIdentity } from "../src/policy/policy.identity.ts";
import { agentCli, resolveAgentCli } from "../src/policy/policy.cli.command.ts";
import { hookEnv, makeSnapshot } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SID = "11111111-2222-4333-8444-555555555555";
const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
const snap = (protect: "off" | "ask" | "manager") => makeSnapshot({ protect });
const ctxOf = (out: string) => (JSON.parse(out).hookSpecificOutput as { additionalContext: string }).additionalContext;

describe("start text", () => {
  test("a worker: who it reports to, the wait rule, what asks, all within budget", () => {
    for (const s of [null, snap("off"), snap("ask"), snap("manager")]) {
      const text = workerIdentity(s, { agent_type: "general-purpose-with-a-long-name-and-more-of-it" });
      expect(text.length).toBeLessThanOrEqual(WORKER_IDENTITY_MAX);
      expect(text).toContain("Report to it");
    }
    expect(workerIdentity(snap("manager"), { agent_type: "coder" })).toEndWith("report back.");
    expect(workerIdentity(snap("ask"), { agent_type: "coder" })).toContain("ask the owner");
    expect(workerIdentity(snap("manager"), {})).toContain("your manager's grant");
    expect(workerIdentity(snap("off"), { agent_type: "a b\n" })).toStartWith("You are a worker;");
    for (const s of [null, snap("off")]) expect(workerIdentity(s, {})).not.toMatch(/push|secret|protect|grant/i);
  });

  test("a main session: its workers, the guide, what asks and (manager mode) how to grant; off never nags", () => {
    for (const s of [null, snap("off"), snap("ask"), snap("manager")]) {
      const text = managerIdentity(s, {});
      expect(text.length).toBeLessThanOrEqual(MANAGER_IDENTITY_MAX);
      expect(text).toContain("You are the manager of the workers");
      expect(text).toContain(`Run \`${agentCli()} guide\` before using any claude-manager command.`);
    }
    for (const s of [null, snap("off")]) expect(managerIdentity(s, {})).not.toMatch(/push|secret|protect|grant/i);
    expect(managerIdentity(snap("ask"), {})).toContain("ask the owner: push/release");
    expect(managerIdentity(snap("manager"), {})).toContain("grant <agent> <cap> --reason");
    expect(managerIdentity(snap("manager"), {})).toContain("is your job, not a bypass");
    expect(managerIdentity(snap("manager"), { CLAUDE_MANAGER_HOST_SESSION: SID })).toContain("`grant_worker`");
  });
});

describe("the guide line always reaches the manager", () => {
  const homes = ["/h", "/tmp/cm-home-XXXXXX", "/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T/cm-home-XXXXXX", "/" + "h".repeat(199), "/" + "h".repeat(1000)];
  for (const home of homes) for (const onPath of [true, false]) {
    test(`home of ${home.length} characters, ${onPath ? "on" : "off"} PATH`, () => {
      process.env.CLAUDE_MANAGER_HOME = join(home, ".claude-manager");
      const cli = resolveAgentCli(onPath ? "/usr/bin/claude-manager" : null);
      expect(cli).toBe(onPath ? "claude-manager" : join(home, ".claude-manager", "bin", "claude-manager"));
      for (const s of [null, snap("off"), snap("ask"), snap("manager")]) for (const env of [{}, { CLAUDE_MANAGER_HOST_SESSION: SID }]) {
        const text = managerIdentity(s, env, cli);
        expect(text).toContain(`Run \`${cli} guide\` before using any claude-manager command.`);
        expect(text).toEndWith(".");
        expect(text.split("`").length % 2).toBe(1); // no command cut in half
        if (onPath || home.length <= 200) expect(text.length).toBeLessThanOrEqual(MANAGER_IDENTITY_MAX);
        if (s?.protect === "manager" && (onPath || home.length <= 200)) expect(text).toContain("Allow a worker's blocked command with");
        if (onPath || home.length < 20) {
          if (onPath || home === "/h" && s?.protect !== "manager") expect(text).toContain("workers status --json");
          if (s && s.protect !== "off") expect(text).toContain("These ask the owner: ");
        }
      }
    });
  }
});

describe("hooks", () => {
  test("session-start reaches every main session, however started; the brain only managers; subagents and brain runs get nothing", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "cm-id-proj-")));
    const brain = emptyBrain();
    brain.sections.goal = [{ id: "b1", text: "Ship it", src: "owner", at: new Date().toISOString() }]; // real clock: the hook subprocess drops notes older than 120d
    writeBrain(projectKeyOf(dir), brain, readBrain(projectKeyOf(dir)).etag);
    const start = (more: object = {}, env = {}) => handleLifecycle("session-start", { session_id: SID, cwd: dir, ...more }, env, {});
    for (const broken of [false, true]) {
      if (broken) mkdirSync(ctx.app, { recursive: true }), writeFileSync(join(ctx.app, "policy.compiled.json"), "{broken");
      expect(ctxOf(start())).toStartWith("You are the manager of");
      expect(ctxOf(start({ agent_type: "coder" }))).not.toContain("Ship it");
      const both = ctxOf(start({ agent_type: "manager", source: "startup" }));
      expect(both.indexOf("- Ship it")).toBeLessThan(both.indexOf("You are the manager of"));
      expect(both).toContain("- Ship it");
    }
    expect(start({ agent_id: "a1" })).toBe("");
    expect(start({}, { CLAUDE_MANAGER_BRAIN_RUN: "1" })).toBe("");
  });

  test("subagent-start through the real entry: identity JSON, exit 0; garbage fails open", async () => {
    const e = hookEnv();
    try {
      const spawn = async (stdin: string) => {
        const proc = Bun.spawn([process.execPath, CLI, "hook", "subagent-start"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
        const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
        return { stdout, code };
      };
      const ok = await spawn(JSON.stringify({ session_id: SID, agent_id: "a1", agent_type: "coder", cwd: e.project }));
      expect(ctxOf(ok.stdout)).toContain("You are a coder worker");
      expect(await spawn("{not json")).toEqual({ stdout: "", code: 0 });
    } finally {
      e.cleanup();
    }
  });
});
