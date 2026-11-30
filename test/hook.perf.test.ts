import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";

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
  bin = join(dir, "claude-manager");
  await buildBinary(bin);
  e = hookEnv();
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  e?.cleanup();
});

test(`hook pre-tool-use p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  const stdin = JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Edit", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project });
  await runHookProc([bin], e.env, stdin); // warm the file cache
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = await runHookProc([bin], e.env, stdin);
    times.push(performance.now() - t0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("allow");
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(RUNS * 0.5)]!;
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  expect(existsSync(join(e.app, "heartbeat", "s", "a.json"))).toBe(true); // the worker's tool beat rides on every call
  console.log(`hook perf: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms over ${RUNS} runs (budget ${P95_BUDGET_MS}ms, asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);

test(`hook permission-request --workers-only p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  const stdin = JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "s", agent_id: "a", agent_type: "coder", permission_mode: "default", tool_name: "Edit", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project });
  const run = async () => {
    const proc = Bun.spawn([bin, "hook", "permission-request", "--workers-only"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { stdout, code };
  };
  await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = await run();
    times.push(performance.now() - t0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.decision.behavior).toBe("deny"); // judged in full (the matrix allows it, outside extraPaths): same snapshot read as PreToolUse, no sqlite
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(RUNS * 0.5)]!;
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  console.log(`hook permission-request perf: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms over ${RUNS} runs (budget ${P95_BUDGET_MS}ms, asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);

test(`hook sleep (Stop) p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: awake snapshot (no sleep window), so each run exercises the same parse + decide path without writing reports.
  const stdin = JSON.stringify({ hook_event_name: "Stop", session_id: "s", cwd: e.project, permission_mode: "default", last_assistant_message: "done" });
  const run = async () => {
    const proc = Bun.spawn([bin, "hook", "sleep"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { stdout, code };
  };
  await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = await run();
    times.push(performance.now() - t0);
    expect(r).toEqual({ stdout: "", code: 0 });
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(RUNS * 0.5)]!;
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  console.log(`hook sleep perf: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms over ${RUNS} runs (budget ${P95_BUDGET_MS}ms, asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);

for (const kb of [20, 200]) test(`hook handback (Stop) with a ${kb} KB last message, p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: ends in a hand-back the shared snapshot does not allow (main push is ask), so every run detects and looks up the row.
  const message = `${"Summary line of a long report. ".repeat(kb * 32)}Should I push and run the tests?`;
  const stdin = JSON.stringify({ hook_event_name: "Stop", session_id: "s", cwd: e.project, permission_mode: "default", agent_type: "manager", last_assistant_message: message });
  const run = async () => {
    const proc = Bun.spawn([bin, "hook", "handback"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { stdout, code };
  };
  await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = await run();
    times.push(performance.now() - t0);
    expect(r).toEqual({ stdout: "", code: 0 });
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(RUNS * 0.5)]!;
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  console.log(`hook handback ${kb} KB perf: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms over ${RUNS} runs (budget ${P95_BUDGET_MS}ms, asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);

test(`hook user-prompt-submit p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: a push order writes the order and an audit line; with no transcript the check rejects at once (no wait).
  const session = "11111111-2222-4333-8444-555555555555";
  const stdin = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: session, cwd: e.project, permission_mode: "default", prompt: "push dan buat release" });
  const run = async () => {
    const proc = Bun.spawn([bin, "hook", "user-prompt-submit"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { stdout, code };
  };
  await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = await run();
    times.push(performance.now() - t0);
    expect(r).toEqual({ stdout: "", code: 0 });
  }
  expect(JSON.parse(readFileSync(join(e.app, "orders", `${session}.json`), "utf8")).caps).toEqual(["push"]);
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(RUNS * 0.5)]!;
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  console.log(`hook user-prompt-submit perf: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms over ${RUNS} runs (budget ${P95_BUDGET_MS}ms, asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);

test(`hook subagent-start p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  const stdin = JSON.stringify({ hook_event_name: "SubagentStart", session_id: "s", agent_id: "a", agent_type: "coder", cwd: e.project });
  const run = async () => {
    const proc = Bun.spawn([bin, "hook", "subagent-start"], { env: e.env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { stdout, code };
  };
  await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = await run();
    times.push(performance.now() - t0);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("SubagentStart");
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(RUNS * 0.5)]!;
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  console.log(`hook subagent-start perf: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms over ${RUNS} runs (budget ${P95_BUDGET_MS}ms, asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);

test(`hook pre-tool-use, main session with a 2 MB transcript, p95 <= ${P95_LIMIT_MS} ms on the compiled binary`, async () => {
  // test-only: 2 MB transcript ending at 65 % of a 200k window. The first call reads its tail and nudges; later calls only stat it.
  const transcript = join(dir, "main.jsonl");
  const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 130_000 };
  const pad = `${JSON.stringify({ type: "user", pad: "x".repeat(1000) })}\n`.repeat(2048);
  writeFileSync(transcript, `${pad}${JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-5", usage } })}\n`);
  const stdin = JSON.stringify({ session_id: "m", tool_name: "Read", tool_input: { file_path: join(e.project, "a.ts") }, cwd: e.project, transcript_path: transcript });
  const first = await runHookProc([bin], e.env, stdin);
  expect(JSON.parse(first.stdout).hookSpecificOutput.additionalContext).toStartWith("Context is at ~65%");
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const r = await runHookProc([bin], e.env, stdin);
    times.push(performance.now() - t0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("allow");
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(RUNS * 0.5)]!;
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  console.log(`hook main 2MB perf: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms over ${RUNS} runs (budget ${P95_BUDGET_MS}ms, asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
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
  const run = async () => {
    const proc = Bun.spawn([bin, "hook", "session-start"], { env: procEnv, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { stdout, code };
  };
  const ctx = JSON.parse((await run()).stdout).hookSpecificOutput.additionalContext as string;
  expect(ctx).toContain("global rule 0");
  expect(ctx).toContain("more notes in the archive");
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    expect((await run()).code).toBe(0);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(RUNS * 0.95) - 1]!;
  console.log(`hook session-start perf: p95=${p95.toFixed(1)}ms over ${RUNS} runs (asserting ${P95_LIMIT_MS}ms${STRICT ? ", strict" : ""})`);
  expect(p95).toBeLessThanOrEqual(P95_LIMIT_MS);
}, 60_000);
