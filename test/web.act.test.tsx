import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { NowRow } from "../src/web/components/act.helpers.tsx";
import { ActFace, ActMark, NowLine } from "../src/web/components/act.mark.tsx";
import { ToolRow } from "../src/web/components/manager.chat.tool.tsx";
import { TalkButton, type Talk } from "../src/web/components/mic.button.tsx";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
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
    expect(of(["Read", "Grep", "Glob", "LS"])).toEqual(["read", "look", "look", "look"]);
    expect(of(["WebSearch", "WebFetch", "mcp__playwright__browser_click"])).toEqual(["web", "web", "web"]);
    expect(of(["Bash", "TodoWrite", "mcp__db__query", "Foo"])).toEqual(["run", "plan", "tool", "tool"]);
    expect(of(["Agent", "AskUserQuestion", "ExitPlanMode"])).toEqual(["helpers", "you", "you"]);
    expect(actOfTool(null)).toBe("think");
  });
  test("a mood, mark, bot state and presence", () => {
    expect([actOfMood("planning"), actOfMood("planning", "Grep"), actOfMood("waiting"), actOfMood("stopped"), actOfMood("done")]).toEqual(["think", "look", "helpers", "paused", "done"]);
    expect([actOfMark("working"), actOfMark("waiting"), actOfMark("failed")]).toEqual(["think", "you", "failed"]);
    expect([actOfBotState("working", "Bash"), actOfBotState("working"), actOfBotState("idle"), actOfBotState("stopped")]).toEqual(["run", "think", "idle", "paused"]);
    expect([actOfPresence("working"), actOfPresence("waiting"), actOfPresence("idle"), actOfPresence("offline")]).toEqual(["think", "you", "idle", "offline"]);
  });
  test("in both languages", () => {
    expect([actWords("think"), actWords("helpers", 1), actWords("helpers", 2), actWords("you")]).toEqual(["Thinking", "Waiting on 1 helper", "Waiting on 2 helpers", "Waiting for you"]);
    setCurrentLang("id");
    expect([actWords("think"), actWords("helpers", 2), actWords("you")]).toEqual(["Berpikir", "Menunggu 2 helper", "Menunggu Anda"]);
  });
});

describe("the now line", () => {
  const all: TurnFacts = { writing: false, approvals: [approval], calls: [call("Bash", { description: "Run the tests" })], workers: [helper] };
  test("first match: you, then the step, then the helpers, then thinking", () => {
    expect(nowOf(all)).toMatchObject({ act: "you", detail: "permission: running a command" });
    expect(nowOf({ ...all, approvals: [{ ...approval, status: "allowed" } as Approval] })).toEqual({ act: "run", since: 1000 });
    expect(nowOf({ ...all, approvals: [], calls: [call("ExitPlanMode")] })).toEqual({ act: "you", detail: "your OK on its plan", since: 1000 });
    expect(nowOf({ ...all, approvals: [], calls: [call("Agent", { subagent_type: "coder" })] })).toMatchObject({ act: "helpers", count: 1, helpers: [{ name: "Cody", task: "X" }] });
    expect(nowOf({ ...all, approvals: [], calls: [], workers: [] })).toEqual({ act: "think" });
    expect(nowOf({ ...all, approvals: [], calls: [call("Read", {}, "done")], workers: null })).toEqual({ act: "think", detail: "preparing the next step" });
  });
  test("while the memory is tidied it never says thinking; the other answers stay", () => {
    const quiet: TurnFacts = { writing: false, calls: [], workers: [], tidying: true };
    expect(nowOf(quiet)).toBeNull();
    expect(nowOf({ ...quiet, calls: [call("Read", {}, "done")] })).toBeNull();
    expect(nowOf({ ...quiet, workers: [helper] })).toMatchObject({ act: "helpers", count: 1 });
    expect(nowOf({ ...quiet, approvals: [approval] })).toMatchObject({ act: "you" });
    expect(nowOf({ ...quiet, tidying: false })).toEqual({ act: "think" });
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
    expect(renderToStaticMarkup(<NowRow act="helpers" since={1000} />)).toContain("Waiting for helpers");
  });
});

describe("the strip under a listing chat", () => {
  const bot = { taskId: "w1", name: "general-purpose", nickname: "General helper", step: "Reading files", since: "2026-01-01T00:00:00Z" };
  const strip = (listed?: boolean) => renderToStaticMarkup(<ActivityStrip speaker={CLAUDE_SPEAKER} live mood="waiting" label="Waiting on 1 helper" bots={[bot]} listed={listed} />);
  test("keeps the header and a toggle, and leaves the chips and the repeated words out", () => {
    expect(strip(true)).toContain('aria-expanded="false"');
    expect(strip(true)).toContain("1 working");
    expect(strip(true)).not.toContain("Waiting on 1 helper");
    expect(strip(true)).not.toContain("Reading files");
    expect(strip()).toContain("Reading files");
    expect(strip()).toContain("Waiting on 1 helper");
  });
});

describe("the helpers waited for", () => {
  const worker = (taskId: string, type: string, seconds: number, description: string, lastTool = "Edit") =>
    ({ taskId, type, description, lastTool, status: "running", startedAt: new Date(Date.now() - seconds * 1000).toISOString() }) as WorkerView;
  const of = (workers: WorkerView[], more: Partial<TurnFacts> = {}) => nowOf({ writing: false, calls: [], workers, ...more })!;
  const two = [worker("w2", "general-purpose", 45, "Search /Users/someone/app/src/list.tsx", "Grep"), worker("w1", "coder", 359, "T-12 fix the save button")];

  test("the longest running first, with plain names, titles and steps", () => {
    expect(of(two).helpers).toMatchObject([
      { taskId: "w1", name: "Cody", task: "Fix the save button", step: "Editing files" },
      { taskId: "w2", name: "General helper", task: "Search …/list.tsx", step: "Searching the project" },
    ]);
    const live = [{ parentToolUseId: "tu", lastTool: "Bash" }];
    expect(of([{ ...two[1]!, toolUseId: "tu" }], { groups: live }).helpers![0]!.step).toBe("Running commands");
  });
  test("one helper is one line", () => {
    const h = renderToStaticMarkup(<NowRow {...of([two[1]!])} />);
    expect(h).toContain("Waiting on Cody");
    expect(h).toContain("Fix the save button");
    expect(h).toContain("Editing files");
    expect(h).toContain(">5m 59s<");
    expect(h).not.toContain("<button");
    expect(h).not.toContain("<ul");
  });
  test("several get a heading and a row each, a button where the live view opens; times are not announced", () => {
    const h = renderToStaticMarkup(<NowRow {...of(two)} onOpenWorker={() => {}} />);
    expect(h).toContain(">Waiting on 2 helpers<");
    expect(h).toContain('aria-label="Cody, Fix the save button, Editing files. Open its live view"');
    expect(h).not.toContain("general-purpose\"");
    expect(h).not.toContain("T-12");
    expect(h).not.toMatch(/aria-label="[^"]*\d+s/);
    expect(h).toContain('<span aria-hidden="true" class="shrink-0 text-muted-foreground tabular-nums">45s</span>');
  });
  test("a row reads task first, then who and the step; without a task the name leads", () => {
    const h = renderToStaticMarkup(<NowRow {...of([...two, worker("w3", "coder", 10, "", "Read")])} />);
    expect(h.indexOf(">Fix the save button<")).toBeGreaterThan(-1);
    expect(h.indexOf(">Fix the save button<")).toBeLessThan(h.indexOf(">Cody · Editing files<"));
    expect(h).toMatch(/>Cody<\/span><span[^>]*>Reading files</);
    expect(h).toContain('title="Fix the save button · Editing files"');
  });
  test("reading a file and searching wear different badges", () => {
    expect([actOfTool("Read"), actOfTool("Grep")]).toEqual(["read", "look"]);
    expect(renderToStaticMarkup(<ActMark act="read" />)).toContain("lucide-file-text");
    expect(renderToStaticMarkup(<ActMark act="look" />)).not.toContain("lucide-file-text");
  });
  test("up to six all show", () => {
    const h = renderToStaticMarkup(<NowRow {...of([1, 2, 3, 4, 5, 6].map((n) => worker(`w${n}`, "coder", 100 - n, "")))} />);
    expect(h.match(/<li /g)).toHaveLength(6);
    expect(h).not.toContain("<button");
  });
  test("more than six fold behind 'Show 2 more', in Indonesian too", () => {
    setCurrentLang("id");
    const many = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => worker(`w${n}`, "coder", 100 - n, ""));
    const h = renderToStaticMarkup(<NowRow {...of(many)} />);
    expect(h).toContain("Menunggu 8 helper");
    expect(h.match(/<li /g)).toHaveLength(6);
    expect(h).toContain("Tampilkan 2 lagi");
    expect(h).toContain('aria-label="Cody, Mengubah file"');
  });
});

describe("the pictures", () => {
  test("resting states have their own words and pictures", () => {
    expect([actWords("idle"), actWords("asleep"), actWords("offline")]).toEqual(["Idle", "Asleep", "Offline"]);
    expect(renderToStaticMarkup(<ActMark act="idle" />)).toContain("lucide-coffee");
    expect(renderToStaticMarkup(<ActMark act="offline" />)).toContain("lucide-wifi-off");
    setCurrentLang("id");
    expect([actWords("idle"), actWords("asleep"), actWords("offline")]).toEqual(["Menganggur", "Tidur", "Offline"]);
  });
  test("a face rests the same way when idle or offline as when asleep; only the small picture differs", () => {
    const face = (act: "idle" | "offline" | "asleep") => renderToStaticMarkup(<ActFace act={act} size={32}><i /></ActFace>).replace(/<svg.*<\/svg>/, "").replaceAll(act, "");
    expect(face("idle")).toBe(face("asleep"));
    expect(face("offline")).toBe(face("asleep"));
  });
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
    for (const name of ["dot", "tick", "plane", "brain", "bar", "wrench", "text", "drop"]) expect(moving).toContain(`animation: act-${name}`);
    for (const name of ["text", "drop"]) {
      const frames = new RegExp(`@keyframes act-${name} \\{(.*?\\})\\s*\\}`, "s").exec(css)![1]!;
      const props = [...frames.matchAll(/([a-z-]+):/g)].map((m) => m[1]!);
      expect(props.length).toBeGreaterThan(0);
      expect(props.filter((p) => p !== "transform" && p !== "opacity")).toEqual([]);
    }
  });
  test("dictation being written down wears its mark, not the pencil, wherever it is shown", async () => {
    const talk = { mic: { state: "sending", elapsed: 0, toggle: () => {} }, noting: false, talking: false } as unknown as Talk;
    expect(renderToStaticMarkup(<TalkButton talk={talk} />)).toContain('data-act="hear"');
    for (const file of ["mic.button", "voice.status", "speech.try", "recording.text"]) {
      const source = await Bun.file(new URL(`../src/web/components/${file}.tsx`, import.meta.url)).text();
      expect(source).toContain('<ActMark act="hear"');
      expect(source).not.toContain('<ActMark act="write"');
    }
  });
  test("saving is a tray with an arrow, dictation sound bars and text lines, neither the pencil", () => {
    const save = renderToStaticMarkup(<ActMark act="save" alone />);
    const hear = renderToStaticMarkup(<ActMark act="hear" alone />);
    expect(save).toContain('aria-label="Saving"');
    expect(save.match(/act-drop/g)).toHaveLength(1);
    expect(hear).toContain('aria-label="Writing down what was said"');
    expect(hear.match(/act-sound/g)).toHaveLength(2);
    expect(hear.match(/act-text/g)).toHaveLength(3);
    for (const mark of [save, hear]) expect(mark).not.toContain("act-pen");
    setCurrentLang("id");
    expect(renderToStaticMarkup(<ActMark act="save" alone />)).toContain('aria-label="Menyimpan"');
    expect(renderToStaticMarkup(<ActMark act="hear" alone />)).toContain('aria-label="Menuliskan ucapan"');
  });
});
