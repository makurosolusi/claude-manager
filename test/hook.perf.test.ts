import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";
import { exeSuffix } from "../src/install/live.binary.ts";
import { bestOfRounds, speedLimit, timedRound } from "./perf.limit.ts";

const RUNS = 30;
/** Spec §3 performance budget for one hook call on the compiled binary; asserted only with CM_PERF_STRICT=1. */
const P95_BUDGET_MS = 50;
/** Default bound: catches a real regression (e.g. sqlite or config loaded on the hot path) without failing on a loaded machine. */
const HOOK_P95_SANITY_MS = 150;
const STRICT = process.env.CM_PERF_STRICT === "1";
const P95_LIMIT_MS = STRICT ? P95_BUDGET_MS : HOOK_P95_SANITY_MS;

let dir: string;
let bin: string;
let e: ReturnType<typeof hookEnv>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cm-hookperf-"));
  bin = join(dir, `claude-manager${exeSuffix()}`); // Bun adds .exe on Windows
  await buildBinary(bin);
  e = hookEnv();
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  e?.cleanup();
});

/** Runs `call` in rounds of RUNS and asserts the best round's p95. */
async function expectP95(label: string, call: () => Promise<unknown>) {
  const limit = speedLimit(P95_LIMIT_MS);
  const p95 = await bestOfRounds(limit, () => timedRound(`${label} (budget ${P95_BUDGET_MS}ms, asserting ${limit}ms${STRICT ? ", strict" : ""})`, RUNS, 0.95, call));
  expect(p95).toBeLessThanOrEqual(limit);
}

async function spawnHook(name: string, stdin: string, env: Record<string, string | undefined> = e.env) {
  const proc = Bun.spawn([bin, "hook", name], { env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { stdout, code };
}

test(`hook pre-tool-use p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  const stdin = JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Edit", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project });
  await runHookProc([bin], e.env, stdin); // warm the file cache
  await expectP95("hook perf", async () => {
    const r = await runHookProc([bin], e.env, stdin);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("allow");
  });
  expect(existsSync(join(e.app, "heartbeat", "s", "a.json"))).toBe(true); // the worker's tool beat rides on every call
}, 60_000);

test(`hook pre-tool-use on a scoped bun test in this repo p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // This repo has far more than MAX_TEST_FILES test files: an explicit file must be judged without walking the folder.
  const repo = join(import.meta.dir, "..");
  const stdin = JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: "echo x | bun test test/policy.fullsuite.test.ts" }, cwd: repo });
  await runHookProc([bin], e.env, stdin);
  await expectP95("hook scoped-test perf", async () => {
    const r = await runHookProc([bin], e.env, stdin);
    expect(r.stdout).not.toMatch(/Broad test run refused|Full test suite refused/);
  });
}, 60_000);

test(`hook sleep (Stop) p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: awake snapshot (no sleep window), so each run exercises the same parse + decide path without writing reports.
  const stdin = JSON.stringify({ hook_event_name: "Stop", session_id: "s", cwd: e.project, permission_mode: "default", last_assistant_message: "done" });
  await spawnHook("sleep", stdin);
  await expectP95("hook sleep perf", async () => expect(await spawnHook("sleep", stdin)).toEqual({ stdout: "", code: 0 }));
}, 60_000);

test(`hook user-prompt-submit p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: a push order writes the order and an audit line; with no transcript the check rejects at once (no wait).
  const session = "11111111-2222-4333-8444-555555555555";
  const stdin = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: session, cwd: e.project, permission_mode: "default", prompt: "push dan buat release" });
  await spawnHook("user-prompt-submit", stdin);
  await expectP95("hook user-prompt-submit perf", async () => expect(await spawnHook("user-prompt-submit", stdin)).toEqual({ stdout: "", code: 0 }));
  expect(JSON.parse(readFileSync(join(e.app, "orders", `${session}.json`), "utf8")).caps).toEqual(["push"]);
}, 60_000);

test(`hook subagent-start p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  const stdin = JSON.stringify({ hook_event_name: "SubagentStart", session_id: "s", agent_id: "a", agent_type: "coder", cwd: e.project });
  await spawnHook("subagent-start", stdin);
  await expectP95("hook subagent-start perf", async () => {
    const r = await spawnHook("subagent-start", stdin);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("SubagentStart");
  });
}, 60_000);

test(`hook pre-tool-use, main session with a 2 MB transcript, p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: 2 MB transcript ending at 65 % of a 200k window. The first call reads its tail; later calls only stat it.
  const transcript = join(dir, "main.jsonl");
  const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 130_000 };
  const pad = `${JSON.stringify({ type: "user", pad: "x".repeat(1000) })}\n`.repeat(2048);
  writeFileSync(transcript, `${pad}${JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-5", usage } })}\n`);
  const stdin = JSON.stringify({ session_id: "m", tool_name: "Read", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project, transcript_path: transcript });
  const first = await runHookProc([bin], e.env, stdin);
  expect(first.stdout).toBe("");
  await expectP95("hook main 2MB perf", async () => expect((await runHookProc([bin], e.env, stdin)).stdout).toBe(""));
}, 60_000);

test(`hook session-start, manager with a full global brain, p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: 200 global notes (the cap), so ranking and the budget cut run on every call.
  const items = Array.from({ length: 200 }, (_, i) => ({
    id: `g${i + 1}`, text: `global rule ${i} ${"w".repeat(120)}`, scope: "global", pinned: i < 2, createdAt: new Date().toISOString(),
    source: { by: "owner" }, uses: i % 7,
  }));
  mkdirSync(join(e.app, "brain"), { recursive: true });
  writeFileSync(join(e.app, "brain", "_global.json"), JSON.stringify({ version: 1, seq: 200, items, candidates: [] }));
  mkdirSync(join(e.app, "host"), { recursive: true }); // the installed hook believes only a session the host owns
  writeFileSync(join(e.app, "host", "owned.json"), JSON.stringify({ "11111111-2222-4333-8444-555555555555": process.pid }));
  const procEnv = { ...e.env, CLAUDE_MANAGER_HOST_SESSION: "11111111-2222-4333-8444-555555555555" };
  const stdin = JSON.stringify({ hook_event_name: "SessionStart", session_id: "m", source: "startup", cwd: e.project });
  const ctx = JSON.parse((await spawnHook("session-start", stdin, procEnv)).stdout).hookSpecificOutput.additionalContext as string;
  expect(ctx).toContain("global rule 0");
  expect(ctx).toContain("more notes in the archive");
  await expectP95("hook session-start perf", async () => expect((await spawnHook("session-start", stdin, procEnv)).code).toBe(0));
}, 60_000);
