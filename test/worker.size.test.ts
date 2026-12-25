import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { helperTokens, SIZE_NOTE, SIZE_REASON, sizeNote,sizeResult, STOP_TOKENS, WARN_TOKENS } from "../src/policy/worker.size.ts";
import { hookEnv, runHookProc } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

let e: ReturnType<typeof hookEnv> | null = null;
afterEach(() => {
  e?.cleanup();
  e = null;
});

const line = (tokens: number) => JSON.stringify({ type: "assistant", isSidechain: true, message: { model: "m", usage: { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: tokens - 1002 } } });

/** A main transcript path with helper `a-1`'s own transcript beside it, ending at `tokens`. */
function helper(tokens: number, tool_name = "Read", tool_input: unknown = {}) {
  e ??= hookEnv();
  const dir = join(e.root, "s-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "agent-a-1.jsonl"), `${line(5000)}\n${line(tokens)}\n{"type":"user"}\n`);
  return { session_id: "s-1", agent_id: "a-1", agent_type: "coder", transcript_path: join(e.root, "s-1.jsonl"), tool_name, tool_input, cwd: e.project };
}

const bash = (command: string) => sizeResult(helper(STOP_TOKENS + 1, "Bash", { command }), STOP_TOKENS + 1);

describe("a helper stops growing", () => {
  test("reads the newest usage of the helper's own transcript; unknown is null", () => {
    expect(helperTokens(helper(123_456))).toBe(123_456);
    expect(helperTokens({ ...helper(200_000), agent_id: undefined })).toBeNull();
    expect(helperTokens({ ...helper(200_000), agent_id: "a-2" })).toBeNull();
    expect(helperTokens({ ...helper(200_000), agent_id: "../x" })).toBeNull();
  });

  test("is told once past the first limit", () => {
    const input = helper(WARN_TOKENS + 1);
    expect(sizeNote(input, {}, WARN_TOKENS)).toBeNull();
    expect(sizeNote(input, {}, WARN_TOKENS + 1)).toBe(SIZE_NOTE);
    expect(sizeNote(input, {}, WARN_TOKENS + 50)).toBeNull();
    expect(sizeResult(input, WARN_TOKENS + 1)).toBeNull();
    expect(SIZE_NOTE).toBe("Your chat is getting long. Finish the point you are on, test it and commit it, then report; list what is left as open. Start no new point.");
    expect(SIZE_REASON).toBe("Commit what is done and report the rest as open");
    expect(SIZE_NOTE).not.toBe(SIZE_REASON);
  });

  test("past the hard limit only saving, a named test run and the report go through", () => {
    for (const command of [
      "git status", "git diff --stat | head -20", "git add a.ts && git commit -m 'fix: a; b && rm'", "git -C /tmp/w commit -am x",
      "git commit -F - <<'EOF'\nfeat: x\n\nrm -rf is only text\nEOF", "git commit -m \"$(cat <<'EOF'\nfeat: x\nEOF\n)\"",
      "cd /tmp/w && bun test test/a.test.ts 2>&1 | tail -20", "claude-manager test --changed", "npx vitest run src/a.test.ts",
    ]) expect({ command, result: bash(command) }).toEqual({ command, result: null });
    for (const command of ["ls", "git log", "git push", "bun test", "bun test --bail", "git status && cat a.ts", "git diff; rm -rf x", "echo $(git status)", ""]) {
      expect({ command, decision: bash(command)?.decision }).toEqual({ command, decision: "deny" });
    }
    expect(sizeResult(helper(STOP_TOKENS + 1), STOP_TOKENS + 1)).toMatchObject({ decision: "deny", reason: SIZE_REASON });
    expect(sizeResult(helper(STOP_TOKENS + 1, "SendMessage"), STOP_TOKENS + 1)).toBeNull();
    expect(sizeResult(helper(STOP_TOKENS), STOP_TOKENS)).toBeNull();
  });

  test("the hook itself adds the note once, then refuses past the hard limit", async () => {
    const run = (input: unknown) => runHookProc(["bun", join(import.meta.dir, "../src/cli.ts")], e!.env, JSON.stringify(input));
    const warn = helper(WARN_TOKENS + 1, "Glob", { pattern: "*" });
    expect(JSON.parse((await run(warn)).stdout).hookSpecificOutput).toEqual({ hookEventName: "PreToolUse", additionalContext: SIZE_NOTE });
    expect((await run(warn)).stdout).toBe("");
    const over = helper(STOP_TOKENS + 1, "Glob", { pattern: "*" });
    expect(JSON.parse((await run(over)).stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: SIZE_REASON });
  });
});
