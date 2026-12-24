import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ActFace, ActMark, NowLine } from "../src/web/components/act.mark.tsx";
import { ToolRow } from "../src/web/components/manager.chat.tool.tsx";
import { actOfBotState, actOfMark, actOfMood, actOfPresence, actOfTool, actWords, nowOf, type TurnFacts } from "../src/web/lib/act.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";

afterEach(() => setCurrentLang("en"));

const call = (name: string, input: unknown = {}, status: ToolCall["status"] = "running"): ToolCall => ({ id: name, name, input, status, startedAt: 1000 });
const helper = { taskId: "w1", type: "coder", status: "running", startedAt: "2026-01-01T00:00:00Z", description: "x" } as WorkerView;
const approval = { id: "p1", status: "pending", kind: "tool", tool: "Bash", createdAt: "2026-01-01T00:00:00Z" } as Approval;

describe("which act", () => {
  test("a tool", () => {
    const of = (names: string[]) => names.map(actOfTool);
    expect(of(["Edit", "Write", "MultiEdit", "NotebookEdit"])).toEqual(["write", "write", "write", "write"]);
    expect(of(["Read", "Grep", "Glob", "LS"])).toEqual(["look", "look", "look", "look"]);
    expect(of(["WebSearch", "WebFetch", "mcp__playwright__browser_click"])).toEqual(["web", "web", "web"]);
    expect(of(["Bash", "TodoWrite", "mcp__db__query"])).toEqual(["run", "run", "run"]);
    expect(of(["Agent", "AskUserQuestion", "ExitPlanMode"])).toEqual(["helpers", "you", "you"]);
    expect(actOfTool(null)).toBe("think");
  });
  test("a mood, mark, bot state and presence", () => {
    expect([actOfMood("planning"), actOfMood("planning", "Read"), actOfMood("waiting"), actOfMood("stopped"), actOfMood("done")]).toEqual(["think", "look", "helpers", "paused", "done"]);
    expect([actOfMark("working"), actOfMark("waiting"), actOfMark("failed")]).toEqual(["think", "you", "failed"]);
    expect([actOfBotState("working", "Bash"), actOfBotState("working"), actOfBotState("idle"), actOfBotState("stopped")]).toEqual(["run", "think", "asleep", "paused"]);
    expect([actOfPresence("working"), actOfPresence("waiting"), actOfPresence("idle"), actOfPresence("offline")]).toEqual(["think", "you", "asleep", "asleep"]);
  });
  test("in both languages", () => {
    expect([actWords("think"), actWords("helpers", 1), actWords("helpers", 2), actWords("you")]).toEqual(["Thinking", "Waiting for 1 helper", "Waiting for 2 helpers", "Waiting for you"]);
    setCurrentLang("id");
    expect([actWords("think"), actWords("helpers", 2), actWords("you")]).toEqual(["Berpikir", "Menunggu 2 pembantu", "Menunggu Anda"]);
  });
});

describe("the now line", () => {
  const all: TurnFacts = { writing: false, approvals: [approval], calls: [call("Bash", { description: "Run the tests" })], workers: [helper] };
  test("first match: you, then the step, then the helpers, then thinking", () => {
    expect(nowOf(all)).toMatchObject({ act: "you", detail: "permission: running a command" });
    expect(nowOf({ ...all, approvals: [{ ...approval, status: "allowed" } as Approval] })).toEqual({ act: "run", since: 1000 });
    expect(nowOf({ ...all, approvals: [], calls: [call("ExitPlanMode")] })).toEqual({ act: "you", detail: "your OK on its plan", since: 1000 });
    expect(nowOf({ ...all, approvals: [], calls: [call("Agent", { subagent_type: "coder" })] })).toMatchObject({ act: "helpers", count: 1, names: ["Cody"] });
    expect(nowOf({ ...all, approvals: [], calls: [], workers: [] })).toEqual({ act: "think" });
    expect(nowOf({ ...all, approvals: [], calls: [call("Read", {}, "done")], workers: null })).toEqual({ act: "think", detail: "preparing the next step" });
  });
  test("hidden while answer text streams", () => {
    expect(nowOf({ ...all, writing: true })).toBeNull();
  });
  test("says what, the detail, and the time from 3 s on", () => {
    const h = renderToStaticMarkup(<NowLine act="run" detail="Run the tests" since={Date.now() - 12_000} />);
    expect(h).toContain("Running a command");
    expect(h).toContain("Run the tests");
    expect(h).toContain(">12s<");
    expect(renderToStaticMarkup(<NowLine act="think" />)).not.toMatch(/\ds</);
    expect(renderToStaticMarkup(<NowLine act="helpers" count={2} names={["Cody", "Tess"]} />)).toContain("Cody and Tess");
  });
});

describe("the pictures", () => {
  test("a mark is named only when it stands alone", () => {
    expect(renderToStaticMarkup(<ActMark act="write" alone />)).toContain('aria-label="Editing files"');
    expect(renderToStaticMarkup(<ActMark act="write" />)).not.toContain("aria-label");
  });
  test("a face wears the badge only with an act", () => {
    expect(renderToStaticMarkup(<ActFace act="run" size={32}><i /></ActFace>)).toContain("act-badge");
    expect(renderToStaticMarkup(<ActFace size={32}><i /></ActFace>)).not.toContain("act-badge");
  });
  test("a running question row waits for his answer, with the bell", () => {
    const h = renderToStaticMarkup(<ToolRow tool={call("AskUserQuestion")} />);
    expect(h).toContain("Waiting for your answer");
    expect(h).toContain('data-act="you"');
    expect(h).not.toContain("Waiting for output");
    setCurrentLang("id");
    expect(renderToStaticMarkup(<ToolRow tool={call("ExitPlanMode")} />)).toContain("Menunggu jawaban Anda");
  });
  test("nothing moves for those who asked for reduced motion", async () => {
    const css = await Bun.file(new URL("../src/web/act.css", import.meta.url)).text();
    const [still, moving] = css.split("@media (prefers-reduced-motion: no-preference)");
    expect(still).not.toContain("animation");
    expect(moving).toContain("animation: act-dot");
  });
});
