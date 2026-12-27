import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendAlert, drainAlerts } from "../src/alerts/alerts.queue.ts";
import { readRecord, writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { hookEnv } from "./hook.fixture.ts";
import { bunOut, type Step, writeTranscript } from "./verify.fixture.ts";

const CLI = ["bun", join(import.meta.dir, "../src/cli.ts")];
const HOST = "h1";
const SESSION = "s1";
const SAMPLE: ReportRecord = {
  v: 1, rid: "r-aaaa1111", key: "k", agentId: "aaaa1111bb", role: "coder", model: "", cwd: "/w", at: "2026-12-01T00:00:00.000Z", status: "DONE", briefHash: "0",
  files: [], commits: [], risk: { level: "low", reasons: [] }, checks: [], shape: { chars: 1, reshaped: false }, need: "none", spot: false, blocks: 0, mgrOffset: 0, label: "",
};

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
    const second = await run("verify-subagent", stopInput("aaaa1111bb", "STATUS: DONE (short, see report)", { stop_hook_active: true }));
    expect(second.stdout).toBe("");
    expect(readFileSync(join(e.app, "verify", HOST, "r-aaaa1111.report.md"), "utf8")).toBe("I did it."); // the reshape pass keeps the full first report
    await run("verify-subagent", stopInput("aaaa1111bb", "I did it.", { stop_hook_active: true }));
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

  test("verify-stop names open work once, after the gate, and only for a manager", async () => {
    e = hookEnv();
    mkdirSync(join(e.app, "tasks"), { recursive: true });
    writeFileSync(join(e.app, "tasks", "open.json"), JSON.stringify({ v: 1, managers: { [HOST]: [{ id: 7, title: "tidy the list", status: "todo", priority: 2, turn: "manager" }] }, projects: {} }));
    const kept = join(e.app, "tasks", "turn.end", `${HOST}.json`);
    const stop = (o: object = {}, env: Record<string, string> = {}) => run("verify-stop", { session_id: SESSION, transcript_path: parent(), cwd: e.project, hook_event_name: "Stop", last_assistant_message: "All done.", background_tasks: [], ...o }, env);
    expect((await stop({ agent_id: "aaaa1111bb" })).stdout).toBe("");
    expect((await stop({}, { CLAUDE_MANAGER_HOST_SESSION: "" })).stdout).toBe("");
    writeTranscript(parent(), [{ text: "launching" }], "claude-opus-5-5");
    worker("dddd4444ee", [{ brief: "x" }, { edit: join(e.project, "auth/login.ts") }]);
    await run("verify-subagent", stopInput("dddd4444ee", "STATUS: DONE\nfixed login"));
    expect(JSON.parse((await stop()).stdout).reason).toContain("r-dddd4444");
    expect(existsSync(kept)).toBe(false); // the gate's block left this check for the next end
    const next = await stop({ last_assistant_message: "Still waiting." });
    expect(JSON.parse(next.stdout)).toMatchObject({ decision: "block", reason: expect.stringContaining('Open work that is your turn (1): T-7 "tidy the list" (not started).') });
    expect(next.code).toBe(0);
    expect((await stop({ last_assistant_message: "Still waiting." })).stdout).toBe("");
  });

  test("a screen report stays blocked until a tester briefed with its id opened a picture", async () => {
    e = hookEnv();
    writeTranscript(parent(), [{ text: "launching" }], "claude-opus-5-5");
    worker("eeee5555ff", [{ brief: "x" }, { edit: join(e.project, "src/card.tsx") }]);
    await run("verify-subagent", stopInput("eeee5555ff", "STATUS: DONE\ncard redone"));
    const stop = () => run("verify-stop", { session_id: SESSION, transcript_path: parent(), cwd: e.project, hook_event_name: "Stop", last_assistant_message: "All done.", background_tasks: [] });
    expect(JSON.parse((await stop()).stdout).reason).toContain("look at the changed screen");
    worker("abcd0006ef", [{ brief: "Test r-eeee5555" }, { read: join(e.root, "card-280.png") }]);
    await run("verify-subagent", stopInput("abcd0006ef", "STATUS: DONE\nPASS: card at 280 px", { agent_type: "tester" }));
    expect(inApp(() => readRecord(HOST, "r-eeee5555"))?.resolved).toMatchObject({ how: "review", ref: "r-abcd0006" });
    expect((await stop()).stdout).toBe("");
  });

  test("verify-stop queues one plain-words nudge for a machine-heavy or wrong-language reply, never blocks, and stays quiet for a plain one", async () => {
    e = hookEnv();
    writeTranscript(parent(), [{ brief: "Tolong rapikan halaman Aktivitas, yang di HP masih terpotong dan belum bisa dipakai." }, { text: "siap" }], "claude-opus-5-5");
    const stop = (reply: string) => run("verify-stop", { session_id: SESSION, transcript_path: parent(), cwd: e.project, hook_event_name: "Stop", last_assistant_message: reply, background_tasks: [] });
    const queued = () => inApp(() => drainAlerts(HOST));
    expect((await stop("Perbaikan halaman Aktivitas sudah selesai dan baris pengingat tidak terpotong lagi di HP.")).stdout).toBe("");
    expect(queued()).toEqual([]);
    const heavy = await stop("- Merged worktree QC9 fixes (sha 916c1983) · Phase 2B next · r-a14ba54f verified · targeted tests 119 pass");
    expect(heavy).toMatchObject({ stdout: "", code: 0 });
    const [nudge, ...more] = queued();
    expect(nudge).toContain("Plain-words check");
    expect(more).toEqual([]);
    const drift = await stop("Still working on the Activity page. The source filter is done and now I am checking the reminder rows on the phone, then I will tell you when it is ready.");
    expect(drift.stdout).toBe("");
    expect(queued().join("\n")).toContain("not in the owner's language");
  });

  test.each([
    ["unset", null, "Tolong rapikan halaman Aktivitas, yang di HP masih terpotong dan belum bisa dipakai."],
    ["set to id", "id", "Please keep going, and tell me when the page is done."],
  ])("verify-stop language check with ownerLanguage %s: Indonesian stays quiet, English is flagged", async (_n, ownerLanguage, typed) => {
    e = hookEnv();
    if (ownerLanguage) writeFileSync(join(e.app, "config.json"), JSON.stringify({ ownerLanguage }));
    const rows = [
      { type: "user", message: { role: "user", content: typed } },
      { type: "user", origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>The result of the task that was run in the background for you is ready.</task-notification>" } },
    ];
    mkdirSync(dirname(parent()), { recursive: true });
    writeFileSync(parent(), rows.map((r) => JSON.stringify(r)).join("\n"));
    const stop = (reply: string) => run("verify-stop", { session_id: SESSION, transcript_path: parent(), cwd: e.project, hook_event_name: "Stop", last_assistant_message: reply, background_tasks: [] });
    const queued = () => inApp(() => drainAlerts(HOST));
    await stop("Sudah digabung dan bersih. Sekarang saya pasang di iMac; pekerjaan yang sedang jalan tidak terputus.");
    expect(queued()).toEqual([]);
    await stop("Still working on the Activity page. The source filter is done and now I am checking the reminder rows on the phone, then I will tell you when it is ready.");
    expect(queued().join("\n")).toContain("not in the owner's language");
  });

  test("only a manager's workers are checked: a plain session gets no block, record or file; a terminal install with --main does", async () => {
    e = hookEnv();
    worker("abab1212cd", [{ brief: "x" }]);
    const plain = await run("verify-subagent", stopInput("abab1212cd", "no status"), { CLAUDE_MANAGER_HOST_SESSION: "" });
    expect(plain).toMatchObject({ stdout: "", code: 0 });
    expect(existsSync(join(e.app, "verify"))).toBe(false);
    const proc = Bun.spawn([...CLI, "hook", "verify-subagent", "--main", "manager"], { env: { ...e.env }, stdin: new Blob([JSON.stringify(stopInput("abab1212cd", "no status"))]), stdout: "pipe", stderr: "pipe" });
    expect(JSON.parse(await new Response(proc.stdout).text()).decision).toBe("block");
    expect(existsSync(join(e.app, "verify", SESSION, "r-abab1212.report.md"))).toBe(true);
  });

  test("a review clears a record only from a review role with a known, different model family", async () => {
    e = hookEnv();
    worker("dddd4444ee", [{ brief: "x" }, { edit: join(e.project, "auth/login.ts") }]);
    await run("verify-subagent", stopInput("dddd4444ee", "STATUS: DONE\nfixed login"));
    worker("abcd0001ef", [{ brief: "Review r-dddd4444" }, { text: "checked" }], "claude-opus-5-5");
    await run("verify-subagent", stopInput("abcd0001ef", "STATUS: DONE\nok", { agent_type: "coder" })); // not a review role
    worker("abcd0002ef", [{ brief: "Review r-dddd4444" }, { text: "checked" }], "claude-sonnet-5-5");
    await run("verify-subagent", stopInput("abcd0002ef", "STATUS: DONE\nok", { agent_type: "reviewer" })); // same family
    worker("abcd0003ef", [{ brief: "Review r-dddd4444" }, { bash: "git diff", out: "@@" }], "claude-opus-5-5");
    await run("verify-subagent", stopInput("abcd0003ef", "STATUS: BLOCKED\nno access", { agent_type: "tester" })); // not DONE
    expect(inApp(() => readRecord(HOST, "r-dddd4444"))?.resolved).toBeUndefined();
    worker("abcd0004ef", [{ brief: "Review r-dddd4444" }], "claude-haiku-5-5");
    await run("verify-subagent", stopInput("abcd0004ef", "STATUS: DONE\nok", { agent_type: "debugger" })); // no assistant turn: model unknown
    expect(inApp(() => readRecord(HOST, "r-dddd4444"))?.resolved).toBeUndefined();
    worker("abcd0005ef", [{ brief: "Review r-dddd4444" }, { text: "checked" }], "claude-haiku-5-5");
    await run("verify-subagent", stopInput("abcd0005ef", "STATUS: DONE\nok", { agent_type: "debugger" }));
    expect(inApp(() => readRecord(HOST, "r-dddd4444"))?.resolved).toMatchObject({ how: "review", ref: "r-abcd0005" });
  });

  test("the lazy sweep drops verify dirs and alert queues untouched for 7 days, at most once a day", async () => {
    e = hookEnv();
    const old = (Date.now() - 8 * 24 * 3600_000) / 1000;
    inApp(() => {
      writeRecord({ ...(JSON.parse(JSON.stringify(SAMPLE)) as ReportRecord), key: "old1" });
      appendAlert("old1", { kind: "verify", text: "x" });
      appendAlert("new1", { kind: "verify", text: "y" });
      for (const p of [join(e.app, "verify", "old1"), join(e.app, "verify", "old1", "r-aaaa1111.json"), join(e.app, "heartbeat", "old1", "_alerts.jsonl")]) utimesSync(p, old, old);
      rmSync(join(e.app, "verify", "_sweep.json"));
      writeRecord({ ...SAMPLE, key: "new1" });
    });
    expect(existsSync(join(e.app, "verify", "old1"))).toBe(false);
    expect(existsSync(join(e.app, "heartbeat", "old1", "_alerts.jsonl"))).toBe(false);
    expect(existsSync(join(e.app, "verify", "new1", "r-aaaa1111.json"))).toBe(true);
    expect(existsSync(join(e.app, "heartbeat", "new1", "_alerts.jsonl"))).toBe(true);
  });

  test("regression r-a27a4dc5: an agent with no worker transcript (the compaction summarizer) is neither blocked nor recorded", async () => {
    e = hookEnv();
    writeTranscript(parent(), [{ text: "launching" }], "claude-opus-5-5");
    const r = await run("verify-subagent", stopInput("a27a4dc5301e62afe", "<summary>compacted context</summary>", { agent_type: "manager" }));
    expect(r).toMatchObject({ stdout: "", code: 0 });
    expect(existsSync(join(e.app, "verify"))).toBe(false);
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
