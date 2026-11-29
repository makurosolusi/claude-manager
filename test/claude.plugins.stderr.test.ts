import { describe, expect, test } from "bun:test";
import { interpret, makeSpawnRunner, OLD_CLI_MESSAGE } from "../src/claude/plugins.cli.ts";
import { cliFailure, stderrTail } from "../src/claude/plugins.stderr.ts";

const run = (stdout: string, stderr: string | undefined, code: number | null = 1) => {
  try {
    return interpret("plugin enable a@b", { code, stdout, stderr, timedOut: false }, 1000);
  } catch (e) {
    return (e as Error).message;
  }
};
// Test-only planted secret: it must never reach an error message.
const SECRET = "sk-ant-api03-PLANTEDstderrSecret0001";

describe("plugin CLI failure without JSON", () => {
  test("a crash is not blamed on an old CLI; the masked stderr tail and exit code are shown", () => {
    const msg = run("", "Error: ENOSPC: no space left on device");
    expect(msg).toContain("claude exited with code 1");
    expect(msg).toContain("ENOSPC");
    expect(msg).not.toContain(OLD_CLI_MESSAGE);
  });

  test("an unknown option in stderr or stdout says the CLI is too old", () => {
    expect(run("", "error: unknown option '--json'")).toContain(OLD_CLI_MESSAGE);
    expect(run("error: unknown option '--json'\n", undefined)).toContain(OLD_CLI_MESSAGE);
    expect(run("", "error: unrecognized argument --json")).toContain(OLD_CLI_MESSAGE);
  });

  test("no stderr at all: just the exit code, no old-CLI claim", () => {
    expect(run("", undefined, 2)).toBe("plugin enable a@b: claude exited with code 2");
  });

  test("the tail is masked and capped at 200 chars, keeping the end", () => {
    const msg = cliFailure({ code: 1, stdout: "", stderr: `${"x".repeat(500)} API_KEY=${SECRET} END` }, OLD_CLI_MESSAGE);
    expect(msg).not.toContain(SECRET);
    expect(msg).toContain("END");
    expect(stderrTail(`${"y".repeat(500)}\nlast line`).length).toBeLessThanOrEqual(200);
    expect(stderrTail(`a\n\n  b`)).toBe("a b");
    expect(stderrTail(`token ${SECRET}`)).not.toContain(SECRET);
  });

  test("exit 0 without JSON is still done; a timeout is still 504", () => {
    expect(run("", "noise", 0)).toEqual({ outcome: "ok", message: "plugin enable a@b: done" });
    expect(() => interpret("x", { code: null, stdout: "", timedOut: true }, 1000)).toThrow("timed out");
  });

  test("the spawn runner returns the stderr of a real child", async () => {
    const res = await makeSpawnRunner()([process.execPath, "-e", "console.error('boom-err'); process.exit(3)"], { cwd: process.cwd(), timeoutMs: 10_000 });
    expect(res.code).toBe(3);
    expect(res.stderr).toContain("boom-err");
  });
});
