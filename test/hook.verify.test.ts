import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { drainAlerts } from "../src/alerts/alerts.queue.ts";
import { readRecord } from "../src/verify/verify.store.ts";
import { hookEnv } from "./hook.fixture.ts";
import { bunOut, type Step, writeTranscript } from "./verify.fixture.ts";

const CLI = ["bun", join(import.meta.dir, "../src/cli.ts")];
const HOST = "h1";
const SESSION = "s1";

describe("hook verify-subagent / verify-post / verify-stop (CLI)", () => {
  let e: ReturnType<typeof hookEnv>;
  afterEach(() => e.cleanup());
  const run = async (event: string, stdin: object | string, env: Record<string, string> = {}) => {
    const proc = Bun.spawn([...CLI, "hook", event], { env: { ...e.env, CLAUDE_MANAGER_HOST_SESSION: HOST, ...env }, stdin: new Blob([typeof stdin === "string" ? stdin : JSON.stringify(stdin)]), stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  };
  const inApp = <T>(fn: () => T): T => {
    process.env.CLAUDE_MANAGER_HOME = e.app;
    return fn();
  };
  const parent = () => join(e.root, "proj", `${SESSION}.jsonl`);
  const worker = (agentId: string, steps: Step[], model = "claude-sonnet-5-5") => writeTranscript(join(e.root, "proj", SESSION, "subagents", `agent-${agentId}.jsonl`), steps, model);
  const stopInput = (agentId: string, report: string, o: object = {}) => ({
    session_id: SESSION, transcript_path: parent(), cwd: e.project, agent_id: agentId, agent_type: "coder", hook_event_name: "SubagentStop",
    stop_hook_active: false, agent_transcript_path: join(e.root, "proj", SESSION, "subagents", `agent-${agentId}.jsonl`), last_assistant_message: report, ...o,
  });

  test("no STATUS: saves the full report and blocks once for a reshape; the second pass records it as is", async () => {
    e = hookEnv();
    writeTranscript(parent(), [{ text: "launching" }], "claude-opus-5-5");
    worker("aaaa1111bb", [{ brief: "do x" }, { bash: "ls", out: "a" }]);
    const first = await run("verify-subagent", stopInput("aaaa1111bb", "I did it."));
    expect(first.code).toBe(0);
    const out = JSON.parse(first.stdout) as { decision: string; reason: string };
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("has no STATUS line");
    expect(readFileSync(join(e.app, "verify", HOST, "r-aaaa1111.report.md"), "utf8")).toBe("I did it.");
    expect(inApp(() => readRecord(HOST, "r-aaaa1111"))).toBeNull();
    const second = await run("verify-subagent", stopInput("aaaa1111bb", "I did it.", { stop_hook_active: true }));
    expect(second.stdout).toBe("");
    expect(inApp(() => readRecord(HOST, "r-aaaa1111"))?.label).toContain("no STATUS");
  });

  test("over the cap blocks with the saved path; a checked report queues its label for the manager", async () => {
    e = hookEnv();
    writeTranscript(parent(), [{ text: "launching" }], "claude-opus-5-5");
    worker("bbbb2222cc", [{ brief: "add a migration" }, { edit: join(e.project, "migrations/0001.sql") }, { bash: "bun test", out: bunOut(7) }]);
    const long = `STATUS: DONE\n${"x".repeat(3000)}`;
    expect(JSON.parse((await run("verify-subagent", stopInput("bbbb2222cc", long))).stdout).reason).toContain("3013 chars (cap 2500)");
    expect((await run("verify-subagent", stopInput("bbbb2222cc", "STATUS: DONE\nMigration added, tests pass."))).stdout).toBe("");
    const r = inApp(() => readRecord(HOST, "r-bbbb2222"))!;
    expect(r).toMatchObject({ status: "DONE", model: "claude-sonnet-5-5", need: "verify", risk: { level: "high", reasons: ["data"] }, mgrOffset: Bun.file(parent()).size });
    expect(r.checks.map((c) => c.verdict)).toEqual(["verified"]);
    expect(inApp(() => drainAlerts(HOST))).toEqual([r.label]);
  });

  test("verify-post hands a foreground manager its queued label; a background launch and a worker get nothing", async () => {
    e = hookEnv();
    worker("cccc3333dd", [{ brief: "x" }]);
    await run("verify-subagent", stopInput("cccc3333dd", "STATUS: BLOCKED\nno access"));
    const post = (o: object) => run("verify-post", { session_id: SESSION, cwd: e.project, tool_name: "Agent", hook_event_name: "PostToolUse", ...o });
    expect((await post({ tool_input: { run_in_background: true } })).stdout).toBe("");
    expect((await post({ agent_id: "zz", tool_input: {} })).stdout).toBe("");
    const out = JSON.parse((await post({ tool_input: { run_in_background: false } })).stdout);
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PostToolUse" });
    expect(out.hookSpecificOutput.additionalContext).toContain("[verify r-cccc3333");
    expect((await post({ tool_input: {} })).stdout).toBe(""); // delivered once
  });

  test("verify-stop blocks a done reply while a need is open, and a review by another model clears it", async () => {
    e = hookEnv();
    writeTranscript(parent(), [{ text: "launching" }], "claude-opus-5-5");
    worker("dddd4444ee", [{ brief: "x" }, { edit: join(e.project, "auth/login.ts") }]);
    await run("verify-subagent", stopInput("dddd4444ee", "STATUS: DONE\nfixed login"));
    const stop = (reply: string) => run("verify-stop", { session_id: SESSION, transcript_path: parent(), cwd: e.project, hook_event_name: "Stop", last_assistant_message: reply, background_tasks: [] });
    expect((await stop("Still waiting.")).stdout).toBe("");
    const blocked = JSON.parse((await stop("All done.")).stdout);
    expect(blocked).toMatchObject({ decision: "block" });
    expect(blocked.reason).toContain("r-dddd4444 (risk high: auth)");
    worker("ffff5555aa", [{ brief: "Review report r-dddd4444: read the diff of auth/login.ts" }, { bash: "git diff", out: "@@" }], "claude-opus-5-5");
    await run("verify-subagent", stopInput("ffff5555aa", "STATUS: DONE\nLooks right.", { agent_type: "reviewer" }));
    expect(inApp(() => readRecord(HOST, "r-dddd4444"))?.resolved).toMatchObject({ how: "review", ref: "r-ffff5555" });
    expect((await stop("All done.")).stdout).toBe("");
  });

  test("a manager with no records, a worker's Stop and bad input all pass silently; bad input is one stderr line", async () => {
    e = hookEnv();
    expect(await run("verify-stop", { session_id: SESSION, last_assistant_message: "done" })).toMatchObject({ stdout: "", code: 0 });
    expect(existsSync(join(e.app, "verify"))).toBe(false);
    const bad = await run("verify-subagent", "{not json");
    expect(bad).toMatchObject({ stdout: "", code: 0 });
    expect(bad.stderr).toContain("claude-manager hook verify-subagent: failed (SyntaxError)");
  });
});
