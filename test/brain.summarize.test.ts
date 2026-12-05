import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { STREAM_GRACE_MS, SummarizeError, summarize, summarizeArgs } from "../src/brain/brain.summarize.ts";
import { scriptBin } from "./test.platform.ts";

const FIX = join(import.meta.dir, "fixtures", "brain");
let dir: string;
let bin: string;
let log: string;

// Fake claude: records argv, selected env and stdin to FAKE_LOG, then prints FAKE_STDOUT (or sleeps) and exits FAKE_EXIT.
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cm-sum-"));
  log = join(dir, "log.json");
  bin = await scriptBin(
    join(dir, "fake-claude.ts"),
    `import { writeFileSync } from "node:fs";
const stdin = await new Response(Bun.stdin.stream()).text();
writeFileSync(process.env.FAKE_LOG!, JSON.stringify({ argv: process.argv.slice(2), brainRun: process.env.CLAUDE_MANAGER_BRAIN_RUN, cwd: process.cwd(), stdin }));
if (process.env.FAKE_GRANDCHILD) Bun.spawn(process.platform === "win32" ? ["ping", "-n", "31", "127.0.0.1"] : ["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "inherit" }); // holds our stderr pipe
if (process.env.FAKE_SLEEP) await Bun.sleep(Number(process.env.FAKE_SLEEP));
process.stdout.write(process.env.FAKE_STDOUT ?? "");
process.exit(Number(process.env.FAKE_EXIT ?? 0));
`,
  );
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  for (const k of ["FAKE_STDOUT", "FAKE_EXIT", "FAKE_SLEEP", "FAKE_GRANDCHILD"]) delete process.env[k];
});

function fake(stdout: unknown, exit = 0) {
  process.env.FAKE_LOG = log;
  process.env.FAKE_STDOUT = typeof stdout === "string" ? stdout : JSON.stringify(stdout);
  process.env.FAKE_EXIT = String(exit);
}
const fixture = (name: string) => JSON.parse(readFileSync(join(FIX, name), "utf8"));
const input = { brain: emptyBrain(), delta: "user: hi", model: "claude-haiku-5-5", claudeBin: "" };
const run = (extra = {}) => summarize({ ...input, claudeBin: bin, ...extra });

describe("summarize", () => {
  test("uses structured_output, reports cost and model, sets the argv and env", async () => {
    fake(fixture("summarizer-ok.json"));
    const r = await run();
    expect(r).toEqual({ ops: [{ op: "add", section: "decisions", text: "Use Bun test", why: "already the runner" }], costUsd: 0.0021, model: "claude-haiku-5-5" });
    const seen = JSON.parse(readFileSync(log, "utf8"));
    expect(seen.brainRun).toBe("1");
    expect(seen.argv).toEqual(summarizeArgs("claude-haiku-5-5", Boolean(process.env.ANTHROPIC_API_KEY)));
    for (const flag of ["-p", "--output-format", "--json-schema", "--no-session-persistence", "--permission-prompts", "--max-budget-usd", "--system-prompt", "--tools"]) {
      expect(seen.argv).toContain(flag);
    }
    expect(seen.argv[seen.argv.indexOf("--model") + 1]).toBe("claude-haiku-5-5");
    expect(JSON.parse(seen.argv[seen.argv.indexOf("--json-schema") + 1]).properties.ops.type).toBe("array");
    expect(seen.stdin).toContain("user: hi");
    expect(seen.cwd).not.toBe(process.cwd());
  });

  test("falls back to JSON in the result text when structured_output is absent", async () => {
    const env = fixture("summarizer-ok.json");
    delete env.structured_output;
    env.result = `Here you go:\n\`\`\`json\n{"ops":[{"op":"done","id":"b3"}]}\n\`\`\``;
    fake(env);
    expect((await run()).ops).toEqual([{ op: "done", id: "b3" }]);
    env.result = "ops: [{\"op\":\"remove\",\"id\":\"b1\"}] ok";
    fake(env);
    expect((await run()).ops).toEqual([{ op: "remove", id: "b1" }]);
  });

  test("is_error with a non-zero exit throws SummarizeError with the capped error text", async () => {
    const e = fixture("summarizer-error.json");
    fake(e.stdout, e.exit_code);
    const err = await run().catch((x) => x);
    expect(err).toBeInstanceOf(SummarizeError);
    expect(err.cause).toContain("Not logged in");
  });

  test("is_error with exit 0 still throws, and so does unusable output", async () => {
    fake({ is_error: true, subtype: "success", result: "boom" });
    expect((await run().catch((x) => x)).cause).toContain("boom");
    fake({ is_error: false, result: "no json here" });
    expect(await run().catch((x) => x)).toBeInstanceOf(SummarizeError);
    fake("not an envelope", 0);
    expect(await run().catch((x) => x)).toBeInstanceOf(SummarizeError);
  });

  test("long error text is capped", async () => {
    fake({ is_error: true, result: "e".repeat(5000) }, 1);
    expect((await run().catch((x) => x)).cause.length).toBeLessThanOrEqual(300);
  });

  test("a timeout kills the child and throws", async () => {
    fake(fixture("summarizer-ok.json"));
    process.env.FAKE_SLEEP = "5000";
    const t0 = Date.now();
    const err = await run({ timeoutMs: 300 }).catch((x) => x);
    expect(err).toBeInstanceOf(SummarizeError);
    expect(err.cause).toContain("timed out");
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  test("a timeout returns within the grace period even when a grandchild holds stderr", async () => {
    fake(fixture("summarizer-ok.json"));
    process.env.FAKE_SLEEP = "20000";
    process.env.FAKE_GRANDCHILD = "1";
    const t0 = Date.now();
    const err = await run({ timeoutMs: 300 }).catch((x) => x);
    expect(err).toBeInstanceOf(SummarizeError);
    expect(err.cause).toContain("timed out");
    expect(Date.now() - t0).toBeLessThan(300 + STREAM_GRACE_MS + 1000);
  });

  test("the argv isolates the summarizer: no built-in tools, no MCP servers, no settings sources", () => {
    const argv = summarizeArgs("claude-haiku-5-5", false);
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    expect(argv).toContain("--strict-mcp-config");
    expect(argv).not.toContain("--mcp-config");
    expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("");
    expect(argv[argv.indexOf("--system-prompt") + 1]).not.toContain("CLAUDE.md");
    expect(summarizeArgs("m", true)).toContain("--bare");
  });

  test("an is_error envelope keeps the cost it reports on the error", async () => {
    const run_ = async () => ({ code: 1, stdout: JSON.stringify({ is_error: true, result: "boom", total_cost_usd: 0.04 }), stderr: "" });
    const err = await summarize({ ...input, run: run_ }).catch((x) => x);
    expect(err).toBeInstanceOf(SummarizeError);
    expect(err.costUsd).toBe(0.04);
  });

  test("an injected run replaces the spawn", async () => {
    const r = await summarize({ ...input, run: async () => ({ code: 0, stdout: JSON.stringify({ is_error: false, structured_output: { ops: [] }, total_cost_usd: 0.01 }), stderr: "" }) });
    expect(r).toEqual({ ops: [], costUsd: 0.01, model: "claude-haiku-5-5" });
  });
});
