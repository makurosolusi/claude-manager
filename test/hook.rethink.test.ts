import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { hostSockPath } from "../src/host/host.paths.ts";
import { type HostHandlers, serveHost } from "../src/host/host.socket.ts";
import { rethinkHandlers } from "../src/rethink/rethink.host.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { makeSnapshot, runHookProc } from "./hook.fixture.ts";
import { loopedRequest, noteText } from "./rethink.fixture.ts";
import { fakeReg, MID, worker } from "./tasks.fixture.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

// The real hook command (stdin JSON) against a host socket in an app folder of its own.

const CLI = ["bun", join(import.meta.dir, "../src/cli.ts")];
const home = useTempHome(); // of this process: the tasks and the handlers' track record
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

type Check = (args: Record<string, unknown>) => unknown;

/** A temp app folder; the short root keeps the socket path under its limit. */
function folder() {
  const root = mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "cmr-"));
  cleanups.push(() => removeTempDir(root));
  const app = join(root, "app");
  mkdirSync(app);
  writeFileSync(join(app, "policy.compiled.json"), JSON.stringify(makeSnapshot()));
  const win: Record<string, string> = process.platform === "win32" ? { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", USERPROFILE: root } : {};
  const env = { PATH: process.env.PATH ?? "", HOME: root, CLAUDE_MANAGER_HOME: app, CLAUDE_PROJECT_DIR: root, CLAUDE_MANAGER_NO_OS_NOTIFY: "1", ...win };
  const call = (tool_name: string, tool_input: Record<string, unknown>, over: Record<string, unknown> = {}) => runHookProc(CLI, env, JSON.stringify({ session_id: MID, tool_name, tool_input, cwd: root, ...over }));
  const launch = (subagent_type: string, prompt: string, over?: Record<string, unknown>) => call("Agent", { subagent_type, prompt, description: "draw it" }, over);
  const begin = async (agent_id: string, agent_type = "coder", cwd: string | undefined = root) => {
    const p = Bun.spawn([...CLI, "hook", "subagent-start"], { env, stdin: new Blob([JSON.stringify({ session_id: MID, agent_id, agent_type, cwd })]), stdout: "pipe", stderr: "pipe" });
    const out = await new Response(p.stdout).text();
    await p.exited;
    return (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
  };
  const serve = (handlers: HostHandlers) => {
    const s = serveHost({ handlers, path: hostSockPath(process.platform, join(app, "host")), log: () => {} });
    cleanups.push(() => s.stop());
    return s.ready;
  };
  return { root, app, call, launch, begin, serve, audit: () => (existsSync(join(app, "policy-audit.jsonl")) ? readFileSync(join(app, "policy-audit.jsonl"), "utf8") : "") };
}

/** A host that answers the check with `reply`; `asked` holds the questions. */
async function answering(reply: Check) {
  const f = folder();
  const asked: Record<string, unknown>[] = [];
  await f.serve({ "rethink.check": (a: Record<string, unknown>) => (asked.push(a), reply(a)) } as unknown as HostHandlers);
  return { ...f, asked };
}

/** The real handlers on a request with two "still wrong". */
async function looped() {
  const f = folder();
  const transcriptPath = join(f.root, "t.jsonl");
  writeFileSync(transcriptPath, "");
  const reg = fakeReg([{ id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath }]);
  const t = startTasks({ reg, log: () => {}, budgetPaused: () => false, dbPath: join(home.home, "tasks.db"), everyMs: 3_600_000 });
  cleanups.push(t.dispose);
  const h = rethinkHandlers({ db: t.db, mirror: t.mirror, workers: (id) => reg.workerList(id), log: () => {} });
  await f.serve(h as unknown as HostHandlers);
  return { ...f, reg, h, tick: t.tick, ...loopedRequest(t.db!, Date.now()) };
}

const QUIET = { stdout: "", stderr: "", code: 0 };
const denial = (stdout: string) => (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;

describe("a request that goes round in circles", () => {
  test("a coder is denied before the opus advice, and the audit has none of his words", async () => {
    const s = await looped();
    const brief = `Task: T-${s.step}\nGoal: draw the page of the hidden window again`;
    // The same brief failed twice on sonnet: alone, that is the escalation's denial.
    mkdirSync(join(s.app, "verify"));
    const line = (rid: string) => JSON.stringify({ at: new Date().toISOString(), role: "coder", model: "claude-sonnet-5", rid, briefHash: "h", outcome: "wrong", source: "claims", key: MID, brief });
    writeFileSync(join(s.app, "verify", "track.jsonl"), `${line("r1")}\n${line("r2")}\n`);
    const r = await s.launch("coder", brief);
    const d = denial(r.stdout);
    expect(d.permissionDecision).toBe("deny");
    expect(d.permissionDecisionReason).toContain(`Not started: T-${s.top} is going round in circles.`);
    expect(d.permissionDecisionReason).not.toMatch(/opus/i);
    expect(r.stderr).toBe("");
    const audit = s.audit().trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ role: "verify", rule: "rethink.hold", decision: "deny", tool: "Agent" });
    expect(s.audit()).not.toMatch(/tidak muncul|belum muncul|hidden window|draw/);
    expect(existsSync(join(s.app, "heartbeat", MID, "briefs"))).toBe(false); // nothing waits for a start that never comes

    // Proof that the advice was there to be beaten: once the hold is lifted it speaks.
    s.h["rethink.skip"]({ taskId: s.step, why: "a new wish on an old request", by: "owner:cli" });
    expect(denial((await s.launch("coder", brief)).stdout).permissionDecisionReason).toContain("opus");
  }, 30_000);

  test("a message to its ended coder is denied, to a running one it is sent", async () => {
    const s = await looped();
    const w = worker({ taskId: "w1", name: "wkr-coder-01", description: `task: T-${s.step}` });
    s.reg.briefs.set("w1", `Task: T-${s.step}\nGoal: draw`);
    s.reg.workers.set(MID, [w]);
    await s.tick();
    const send = () => s.call("SendMessage", { to: "wkr-coder-01", message: "try once more" });
    expect(await send()).toEqual(QUIET);
    s.reg.workers.set(MID, [{ ...w, status: "completed" }]);
    await s.tick();
    expect(denial((await send()).stdout).permissionDecisionReason).toContain(`T-${s.top}`);
    expect(s.audit()).not.toContain("try once more");
  }, 30_000);

  test("after a note two coders start at once, and each is told the way after its identity", async () => {
    const s = await looped();
    s.h["rethink.save"]({ taskId: s.step, text: noteText(Date.now()), linksUnchecked: false, by: "owner:cli" });
    const plain = await s.begin("a0");
    const brief = `Task: T-${s.step}\nGoal: draw`;
    expect(await Promise.all([s.launch("coder", brief), s.launch("coder", brief)])).toEqual([QUIET, QUIET]);
    const starts = await Promise.all([s.begin("a1"), s.begin("a2")]);
    for (const text of starts) {
      expect(text.startsWith(`${plain}\nEarlier patches did not cure this.`)).toBe(true);
      for (const part of ["The way on trial: Use the agent's own browser", "Works when: a hidden page scrolls to its end", "Stop when: 2 tries or 1 hour", "Tried before, did not cure it:"]) expect(text).toContain(part);
    }
    expect(await s.begin("a3")).toBe(plain); // no stash left: nothing is told twice
  }, 30_000);
});

describe("which calls ask", () => {
  test("only a manager's coder, debugger or message; the question carries what the host needs", async () => {
    const s = await answering(() => ({}));
    for (const role of ["researcher", "architect", "reviewer", "Explore"]) await s.launch(role, "Task: T-1");
    await s.launch("coder", "Task: T-1", { agent_id: "a1", agent_type: "coder" });
    await s.call("Read", { file_path: join(s.root, "a.ts") });
    expect(s.asked).toEqual([]);
    await s.launch("coder", "Task: T-1");
    await s.launch("debugger", "x".repeat(300_000));
    await s.call("SendMessage", { to: "a1", message: "go on" });
    expect(s.asked[0]).toEqual({ managerId: MID, role: "coder", brief: "Task: T-1", description: "draw it" });
    expect((s.asked[1]!.brief as string).length).toBe(100_000);
    expect(s.asked[2]).toEqual({ managerId: MID, to: "a1", message: "go on" });
  }, 30_000);
});

test("a start held for light work is denied under its own rule; an unknown rule falls back", async () => {
  for (const [rule, row] of [["light.first", "light.first"], ["made.up", "rethink.hold"]]) {
    const s = await answering(() => ({ held: "Not started yet: T-1 is hard", rule }));
    expect(denial((await s.launch("coder", "Task: T-1")).stdout)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("Not started yet: T-1 is hard") });
    expect(JSON.parse(s.audit().trim())).toMatchObject({ role: "verify", rule: row, decision: "deny", tool: "Agent" });
  }
}, 30_000);

describe("no answer starts the worker and prints nothing", () => {
  test("no host", async () => {
    expect(await folder().launch("coder", "Task: T-1")).toEqual(QUIET);
  }, 30_000);

  const answers: [string, Check][] = [
    ["tasks off", () => { throw new CliError("the task system is off", 503, "server"); }],
    ["a crash", () => { throw new TypeError("masih rusak"); }],
    ["null", () => null],
    ["odd shapes", () => ({ held: 5, tell: ["x"] })],
    ["empty texts", () => ({ held: "", tell: "" })],
  ];
  test.each(answers)("%s", async (_name, reply) => {
    const s = await answering(reply);
    expect(await s.launch("coder", "Task: T-1")).toEqual(QUIET);
    expect(s.asked).toHaveLength(1);
    expect(await s.begin("a1")).not.toContain("Earlier patches");
  }, 30_000);

  test("an answer after 1.5 s", async () => {
    const s = await answering(() => new Promise((r) => setTimeout(() => r({ held: "too late" }), 3000)));
    const t = performance.now();
    expect(await s.launch("coder", "Task: T-1")).toEqual(QUIET);
    expect(performance.now() - t).toBeLessThan(2900);
  }, 30_000);
});
