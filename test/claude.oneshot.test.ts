import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OneshotError, STREAM_GRACE_MS, oneshot, type OneshotRun } from "../src/claude/claude.oneshot.ts";
import { readWork, workLogPath } from "../src/work/work.log.ts";
import { scriptBin } from "./test.platform.ts";

let dir: string;
let bin: string;
let log: string;

// Fake claude: records argv, env markers, cwd and stdin to FAKE_LOG, then prints FAKE_STDOUT (or sleeps) and exits FAKE_EXIT.
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cm-oneshot-test-"));
  log = join(dir, "log.json");
  bin = await scriptBin(
    join(dir, "fake-claude.ts"),
    `import { writeFileSync } from "node:fs";
const stdin = await new Response(Bun.stdin.stream()).text();
writeFileSync(process.env.FAKE_LOG!, JSON.stringify({ argv: process.argv.slice(2), oneshot: process.env.CLAUDE_MANAGER_ONESHOT, brainRun: process.env.CLAUDE_MANAGER_BRAIN_RUN, cwd: process.cwd(), stdin }));
if (process.env.FAKE_GRANDCHILD) Bun.spawn(process.platform === "win32" ? ["ping", "-n", "31", "127.0.0.1"] : ["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "inherit" });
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
const base = { purpose: "side_question" as const, prompt: "hello",systemPrompt: "SYS", schema: { type: "object" }, model: "m1", budgetUsd: 0.05, claudeBin: "" };
const go = (extra = {}) => oneshot({ ...base, claudeBin: bin, ...extra });
const injected = (stdout: object): OneshotRun => async () => ({ code: 0, stdout: JSON.stringify(stdout), stderr: "" });

describe("oneshot", () => {
  test("uses structured_output, reports cost and model, sets argv, stdin, cwd and both env markers", async () => {
    fake({ is_error: false, structured_output: { a: 1 }, total_cost_usd: 0.002 });
    expect(await go()).toEqual({ value: { a: 1 }, costUsd: 0.002, model: "m1" });
    const seen = JSON.parse(readFileSync(log, "utf8"));
    expect(seen.oneshot).toBe("1");
    expect(seen.brainRun).toBe("1");
    expect(seen.stdin).toBe("hello");
    expect(seen.cwd).not.toBe(process.cwd());
    const a: string[] = seen.argv;
    expect(a[a.indexOf("--tools") + 1]).toBe("");
    expect(a[a.indexOf("--setting-sources") + 1]).toBe("");
    expect(a[a.indexOf("--output-format") + 1]).toBe("json");
    expect(a[a.indexOf("--json-schema") + 1]).toBe('{"type":"object"}');
    expect(a[a.indexOf("--system-prompt") + 1]).toBe("SYS");
    expect(a[a.indexOf("--max-budget-usd") + 1]).toBe("0.05");
    expect(a[a.indexOf("--model") + 1]).toBe("m1");
    expect(a[a.indexOf("--permission-prompts") + 1]).toBe("none");
    for (const f of ["-p", "--strict-mcp-config", "--no-session-persistence"]) expect(a).toContain(f);
    expect(a).not.toContain("--mcp-config");
  });

  test("given web tools, the run has exactly those, allowed, and still no MCP or settings", async () => {
    let argv: string[] = [];
    const run: OneshotRun = async (a) => ((argv = a), { code: 0, stdout: JSON.stringify({ structured_output: {} }), stderr: "" });
    await oneshot({ ...base, run, tools: ["WebSearch", "WebFetch"] });
    expect(argv[argv.indexOf("--tools") + 1]).toBe("WebSearch,WebFetch");
    expect(argv[argv.indexOf("--allowedTools") + 1]).toBe("WebSearch,WebFetch");
    expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("");
    expect(argv).not.toContain("--mcp-config");
    await oneshot({ ...base, run });
    expect(argv).not.toContain("--allowedTools");
  });

  test("no at sign reaches the child, its attachment switch is off, and one the model copied reads as @ again", async () => {
    let seen: { stdin: string; env: Record<string, string> } | undefined;
    const run: OneshotRun = async (_argv, o) => ((seen = o), { code: 0, stdout: JSON.stringify({ structured_output: { a: "mail me\\u0040x.io", b: [{ c: "\\u0040acme/pkg" }], n: 1, z: null } }), stderr: "" });
    const r = await oneshot({ ...base, prompt: "read @/etc/hosts", run });
    expect(seen!.stdin).toBe("read \\u0040/etc/hosts");
    expect(seen!.env.CLAUDE_CODE_DISABLE_ATTACHMENTS).toBe("1");
    expect(r.value).toEqual({ a: "mail me@x.io", b: [{ c: "@acme/pkg" }], n: 1, z: null });
  });

  test("text a caller quotes comes back unchanged: addresses, typed at signs and code", async () => {
    const texts = [
      "mail a@b.com", "ping @budi, full-width ＠ and small ﹫", "@Component() // see @param\nimport x from \"@acme/pkg\";",
      "const at = 1; // \\u0040 is an at sign\nconst a = \"\\u0040\\uff20\\ufe6b\", b = \"\\\\u0040\", r = /\\@\\u005cu0040/;",
    ];
    for (const text of texts) {
      // A model that copies the quoted part of its input, character for character, into its answer.
      const run: OneshotRun = async (_argv, o) => {
        expect(o.stdin).not.toMatch(/[@＠﹫]/);
        return { code: 0, stdout: JSON.stringify({ structured_output: { heard: o.stdin } }), stderr: "" };
      };
      expect((await oneshot({ ...base, prompt: text, run })).value).toEqual({ heard: text });
    }
  });

  test("falls back to the first JSON in the result text", async () => {
    fake({ is_error: false, result: 'Here:\n```json\n{"b":2}\n```' });
    expect((await go()).value).toEqual({ b: 2 });
    fake({ is_error: false, result: 'x [1,2] y' });
    expect((await go()).value).toEqual([1, 2]);
  });

  test("is_error carries the reported cost, capped text, and unusable output throws", async () => {
    const run: OneshotRun = async () => ({ code: 1, stdout: JSON.stringify({ is_error: true, result: "e".repeat(5000), total_cost_usd: 0.04 }), stderr: "" });
    const err = await oneshot({ ...base, run }).catch((x) => x);
    expect(err).toBeInstanceOf(OneshotError);
    expect(err.costUsd).toBe(0.04);
    expect(err.cause.length).toBeLessThanOrEqual(300);
    const noJson = await oneshot({ ...base, run: injected({ is_error: false, result: "nothing", total_cost_usd: 0.01 }) }).catch((x) => x);
    expect(noJson).toBeInstanceOf(OneshotError);
    expect(noJson.costUsd).toBe(0.01);
  });

  test("logs a start and an end line for one item, with purpose, model, time and cost", async () => {
    rmSync(workLogPath(), { force: true });
    let during: unknown;
    const run: OneshotRun = async () => {
      during = readWork()[0];
      return { code: 0, stdout: JSON.stringify({ structured_output: { a: "SECRET-REPLY" }, total_cost_usd: 0.002 }), stderr: "" };
    };
    await oneshot({ ...base, prompt: "SECRET-PROMPT", run });
    expect(during).toMatchObject({ kind: "model", purpose: "side_question", model: "m1", state: "running", costUsd: null });
    const items = readWork();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ purpose: "side_question", model: "m1", state: "ok", costUsd: 0.002 });
    expect((items[0] as { ms?: number }).ms).toBeGreaterThanOrEqual(0);
    const text = readFileSync(workLogPath(), "utf8");
    expect(text.trim().split("\n")).toHaveLength(2);
    for (const secret of ["SECRET-PROMPT", "SECRET-REPLY", "SYS"]) expect(text).not.toContain(secret);
  });

  test("a failure keeps only its category, and an unreported cost is null", async () => {
    const out = (code: number, stdout: string, stderr = ""): OneshotRun => async () => ({ code, stdout, stderr });
    const cases: [OneshotRun, string][] = [
      [out(1, "", "429 rate limit SECRET-ERR"), "limit"],
      [out(1, JSON.stringify({ is_error: true, result: "401 invalid token SECRET-ERR" })), "signin"],
      [out(0, "SECRET-ERR not json"), "bad_answer"],
      [out(0, JSON.stringify({ result: "SECRET-ERR no value" })), "bad_answer"],
      [async () => { throw new OneshotError("timed out after 45000 ms"); }, "timeout"],
      [async () => { throw new Error("SECRET-ERR boom"); }, "other"],
    ];
    for (const [run, why] of cases) {
      rmSync(workLogPath(), { force: true });
      await expect(oneshot({ ...base, run })).rejects.toBeInstanceOf(OneshotError);
      expect(readWork()).toEqual([expect.objectContaining({ state: "failed", why, costUsd: null })]);
      expect(readFileSync(workLogPath(), "utf8")).not.toContain("SECRET-ERR");
    }
  });

  test("a log that can't be written is reported and the call still succeeds", async () => {
    rmSync(workLogPath(), { force: true });
    mkdirSync(workLogPath(), { recursive: true });
    const said = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await oneshot({ ...base, run: injected({ structured_output: { a: 1 } }) })).value).toEqual({ a: 1 });
      expect(said.mock.calls[0]![0]).toContain("work log: could not write");
    } finally {
      said.mockRestore();
      rmSync(workLogPath(), { recursive: true, force: true });
    }
  });

  test("a timeout kills a grandchild holding stderr and returns within the grace period", async () => {
    fake({ is_error: false, structured_output: {} });
    process.env.FAKE_SLEEP = "20000";
    process.env.FAKE_GRANDCHILD = "1";
    const t0 = Date.now();
    const err = await go({ timeoutMs: 300 }).catch((x) => x);
    expect(err).toBeInstanceOf(OneshotError);
    expect(err.cause).toContain("timed out");
    expect(Date.now() - t0).toBeLessThan(300 + STREAM_GRACE_MS + 1000);
  });

  test("an inherited ANTHROPIC_API_KEY is dropped like every unregistered credential, so --bare never comes from the host env", async () => {
    const seen: string[][] = [];
    const run: OneshotRun = async (argv) => {
      seen.push(argv);
      return { code: 0, stdout: JSON.stringify({ structured_output: {} }), stderr: "" };
    };
    await oneshot({ ...base, run, env: {} });
    await oneshot({ ...base, run, env: { ANTHROPIC_API_KEY: "present" } });
    expect(seen[0]).not.toContain("--bare");
    expect(seen[1]).not.toContain("--bare");
  });
});
