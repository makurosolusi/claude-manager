import { describe, expect, test } from "bun:test";
import { governorResult, OPUS_REASON } from "../src/policy/worker.governor.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const call = (tool_input: unknown, over: Record<string, unknown> = {}) =>
  governorResult({ session_id: "s-1", tool_name: "Agent", tool_input, ...over }, {});

describe("opus needs a reason", () => {
  test("refuses opus for coder, tester, writer and debugger without a reason, also from a helper", () => {
    for (const subagent_type of ["coder", "tester", "writer", "debugger"]) {
      expect(call({ subagent_type, model: "opus", prompt: "Fix it." })).toMatchObject({ decision: "deny", reason: OPUS_REASON });
    }
    expect(call({ subagent_type: "coder", model: "opus", prompt: "Fix it." }, { agent_id: "a-1", tool_name: "Task" })?.decision).toBe("deny");
    expect(OPUS_REASON).toBe('claude-manager: opus costs several times more. Leave the model out (sonnet), or add a line "Why opus: <reason>" to the brief.');
  });

  test("a reason shorter than 15 characters, or not on its own line, is none", () => {
    for (const prompt of ["Why opus: hard", "Why opus:               ", "Why opus:\nthe next line is long enough", "Do not write Why opus: because it is hard here"]) {
      expect(call({ subagent_type: "coder", model: "opus", prompt })?.decision).toBe("deny");
    }
  });

  test("lets a real reason, another model and the other roles through", () => {
    expect(call({ subagent_type: "coder", model: "opus", prompt: "Fix it.\nWhy opus: a race across three processes" })).toBeNull();
    for (const model of [undefined, "sonnet", "haiku"]) expect(call({ subagent_type: "coder", model, prompt: "x" })).toBeNull();
    for (const subagent_type of ["architect", "reviewer", "critic", "my-agent"]) expect(call({ subagent_type, model: "opus", prompt: "x" })).toBeNull();
  });
});
