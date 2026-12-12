import { describe, expect, test } from "bun:test";
import { toolRuns, type RunItem } from "../src/web/lib/chat.runs.ts";

const tools = (id: string, ...toolIds: string[]): RunItem => ({ id, role: "assistant", text: "", toolIds, toolAt: Object.fromEntries(toolIds.map((t) => [t, 0])) });

describe("toolRuns", () => {
  test("folds tool-only messages into the lead, in order", () => {
    const items = [{ id: "u", role: "user", text: "go" }, { ...tools("a", "t1"), text: "Looking", toolAt: { t1: 7 } }, tools("b", "t2"), tools("c", "t3"), tools("d", "t4")];
    const { extra, folded } = toolRuns(items, { lastOfReply: new Set(["d"]) });
    expect([...folded]).toEqual(["b", "c"]);
    expect(extra.get("a")).toEqual(["t2", "t3"]);
  });

  test("never folds the last message of a reply, one with text, an error or a thought", () => {
    const lead = { ...tools("a", "t1"), text: "x", toolAt: { t1: 1 } };
    expect(toolRuns([lead, tools("b", "t2")], { lastOfReply: new Set(["b"]) }).folded.size).toBe(0);
    expect(toolRuns([lead, { ...tools("b", "t2"), text: "said" }]).folded.size).toBe(0);
    expect(toolRuns([lead, { ...tools("b", "t2"), error: "boom" }]).folded.size).toBe(0);
    expect(toolRuns([lead, tools("b", "t2")], { thoughts: { b: { ms: 1, text: "" } } }).folded.size).toBe(0);
  });

  test("needs a lead that ends in tool calls, right before it", () => {
    const trailing = { id: "a", role: "assistant", text: "after", toolIds: ["t1"], toolAt: { t1: 0 } }; // text comes after its tools
    expect(toolRuns([trailing, tools("b", "t2")]).folded.size).toBe(0);
    expect(toolRuns([tools("a", "t1"), { id: "n", role: "notice", text: "!" }, tools("b", "t2")]).folded.size).toBe(0);
    expect(toolRuns([tools("b", "t2")]).folded.size).toBe(0);
  });

  test("transcript items fold when neither side delegated", () => {
    const step = (id: string) => ({ id, name: "Read", input: {} });
    const lead = { id: "a", role: "assistant", text: "ok", steps: [step("s1")] };
    const { extra, folded } = toolRuns([lead, { id: "b", role: "assistant", text: "", steps: [step("s2")] }, { id: "c", role: "assistant", text: "", steps: [step("s3")], agents: [{}] }]);
    expect([...folded]).toEqual(["b"]);
    expect(extra.get("a")).toEqual(["s2"]);
  });
});
