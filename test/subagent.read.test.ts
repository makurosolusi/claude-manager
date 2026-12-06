import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../src/app.paths.ts";
import { lastTokens, readSubagent, SUBAGENT_HEAD_BYTES } from "../src/managers/subagent.read.ts";
import { makeWorkersModule } from "../src/server/workers.api.ts";
import { useTempHome } from "./test.home.ts";

// A worker's own transcript (subagents/agent-<id>.jsonl): brief, tool calls with results, messages, report, tokens.

const home = useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const lines = (...l: unknown[]) => l.map((x) => JSON.stringify(x)).join("\n") + "\n";
const usage = { input_tokens: 10, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 2_000, output_tokens: 990 };
const FIXTURE = lines(
  { type: "user", isSidechain: true, agentId: "aD", message: { role: "user", content: "Stress-test the sw-download e2e test." }, timestamp: "2026-12-06T09:40:00Z" },
  { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "Running it 20 times." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test e2e/sw-download.test.ts" } }], usage }, timestamp: "2026-12-06T09:40:05Z" },
  { type: "user", isSidechain: true, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "20 pass\n0 fail" }] }] } },
  { type: "assistant", isSidechain: true, message: { content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/repo/src/sw.ts" } }], usage: { ...usage, output_tokens: 2_000 } } },
  { type: "user", isSidechain: true, message: { content: [{ type: "tool_result", tool_use_id: "t2", is_error: true, content: "ENOENT" }] } },
  { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "Done: the test is stable." }], usage: { ...usage, output_tokens: 2_500 } } },
);

function writeFixture(name: string, text = FIXTURE): string {
  const dir = join(claudeDir(), "projects", "-repo", MID, "subagents");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

describe("readSubagent", () => {
  test("brief, tool calls paired with their results, messages, the last message and the latest tokens", () => {
    const log = readSubagent(writeFixture("agent-aD.jsonl"));
    expect(log.prompt).toBe("Stress-test the sw-download e2e test.");
    expect(log.steps).toEqual([
      { kind: "text", text: "Running it 20 times.", ts: "2026-12-06T09:40:05Z" },
      { kind: "tool", id: "t1", name: "Bash", input: "bun test e2e/sw-download.test.ts", result: "20 pass\n0 fail", ts: "2026-12-06T09:40:05Z" },
      { kind: "tool", id: "t2", name: "Read", input: "/repo/src/sw.ts", result: "ENOENT", isError: true, ts: null },
      { kind: "text", text: "Done: the test is stable.", ts: null },
    ]);
    expect(log.final).toBe("Done: the test is stable.");
    expect(log.tokens).toBe(10 + 30_000 + 2_000 + 2_500);
    expect(log.truncated).toBe(false);
  });

  test("a line still being written is skipped, and a long run keeps the brief and reads only its end", () => {
    const path = writeFixture("agent-big.jsonl");
    appendFileSync(path, '{"type":"assistant","message":{"content":[{"type":"text","text":"half');
    expect(readSubagent(path).final).toBe("Done: the test is stable.");
    const filler = lines(...Array.from({ length: 400 }, (_, i) => ({ type: "assistant", message: { content: [{ type: "text", text: `${i} ${"x".repeat(2000)}` }] } })));
    const big = writeFixture("agent-big2.jsonl", FIXTURE + filler + lines({ type: "assistant", message: { content: [{ type: "text", text: "end" }], usage } }));
    expect(Buffer.byteLength(FIXTURE + filler)).toBeGreaterThan(SUBAGENT_HEAD_BYTES);
    const log = readSubagent(big);
    expect(log.prompt).toBe("Stress-test the sw-download e2e test.");
    expect(log.final).toBe("end");
    expect(log.truncated).toBe(true);
    expect(lastTokens(big)).toBe(10 + 30_000 + 2_000 + 990);
  });
});

describe("GET /api/managers/:id/workers/:taskId/log", () => {
  const W = { taskId: "task-d", agentId: "aD", type: "debugger", status: "running" };
  const mod = (path: string | null) => makeWorkersModule(async () => ({ workers: [{ ...W, transcriptPath: path }] }));
  const get = (m: ReturnType<typeof mod>, task: string) => m.read(undefined as never, new URL(`http://127.0.0.1/api/managers/${MID}/workers/${task}/log`))! as Promise<Response>;

  test("reads the listed transcript by task id or agent id; 404 for an unknown worker", async () => {
    const m = mod(writeFixture("agent-aD.jsonl"));
    expect(((await (await get(m, "task-d")).json()) as { log: { final: string } }).log.final).toBe("Done: the test is stable.");
    expect((await get(m, "aD")).status).toBe(200);
    expect((await get(m, "nope")).status).toBe(404);
  });

  test("no transcript yet, or a path outside Claude's projects dir: log null, nothing read", async () => {
    expect(await (await get(mod(null), "task-d")).json()).toEqual({ log: null });
    const outside = join(home.home, "agent-x.jsonl");
    writeFileSync(outside, FIXTURE);
    expect(await (await get(mod(outside), "task-d")).json()).toEqual({ log: null });
  });
});
