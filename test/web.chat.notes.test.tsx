import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolGroup } from "../src/web/components/chat.tool.group.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { WorkerStep } from "../src/web/components/workspace.worker.panel.tsx";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { noteReason } from "../src/web/lib/chat.tool.line.ts";
import type { ChatState, ToolCall }from "../src/web/lib/managers.model.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";

const bash = (id: string, command: string, over: Partial<ToolCall> = {}): ToolCall => ({ id, name: "Bash", input: { command }, status: "done", ...over });
const bad = (id: string, command: string, preview: string) => bash(id, command, { status: "error", preview });
const RED = "text-tone-danger";

describe("noteReason", () => {
  const of = (preview: string, name = "Bash") => noteReason({ name, preview });
  test("says only what the output says", () => {
    expect(of("Exit code 1\nls: x: No such file or directory")).toBe("ended with code 1");
    expect(of("PreToolUse:Bash hook error: claude-manager: not allowed")).toBe("refused by the protection");
    expect(of("Exit code 143\nCommand timed out after 2m 0s")).toBe("timed out");
    expect(of("[Request interrupted by user for tool use]")).toBe("stopped");
    expect(of("File does not exist.", "Read")).toBe("not found");
    expect(of("Nothing to do")).toBe("did not finish cleanly");
    expect(noteReason({ name: "Bash" })).toBe("did not finish cleanly");
  });
  test("words inside a command's own output are not taken as the reason", () => {
    expect(of("Exit code 1\n(fail) the request timed out after 5s")).toBe("ended with code 1");
  });
});

describe("a step that failed while the work went on is a grey note", () => {
  const tools = [bad("a", "ls nope", "Exit code 1"), bad("b", "scan", "Exit code 1"), bad("c", "apply", "nothing to do"), bash("d", "echo ok")];
  test("folded: a grey count, no red, no note rows", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={tools} />);
    expect(html).toContain("3 notes");
    expect(html).not.toContain(RED);
    expect(html).not.toContain("failed");
    expect(html).not.toContain("ls nope");
  });
  test("opened: each note says its reason in words, the output not red", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={tools} defaultOpen />);
    expect(html).toContain("ls nope");
    expect(html).toContain("ended with code 1");
    expect(html).toContain("did not finish cleanly");
    expect(html).not.toContain(RED);
    const one = renderToStaticMarkup(<ToolGroup tools={[tools[0]!]} defaultOpen />);
    expect(one).toContain("Exit code 1");
    expect(one).not.toContain(RED);
  });
  test("one note is singular; a failed edit keeps its failure title", () => {
    const edit: ToolCall = { id: "e", name: "Edit", input: { file_path: "/p/a.ts", old_string: "a", new_string: "b" }, status: "error" };
    expect(renderToStaticMarkup(<ToolGroup tools={[edit]} />)).toContain("1 note<");
    expect(renderToStaticMarkup(<ToolGroup tools={[edit]} defaultOpen />)).toContain("Couldn&#x27;t edit p/a.ts");
  });
  test("the call that stopped the work stays listed and red; the others stay notes", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[tools[0]!, bad("z", "deploy now", "Exit code 2")]} failedId="z" />);
    expect(html).toContain("1 failed");
    expect(html).toContain("1 note<");
    expect(html).toContain("deploy now");
    // The failure's picture stands in the badge, before its words.
    expect(html).toMatch(/lucide-circle-alert[^>]*>(?:<\/?(?:circle|line|path)[^>]*>)*<\/svg><span[^>]*>1 failed/);
    expect(html).toContain(RED);
    expect(html).not.toContain("ls nope");
  });
});

describe("the chat marks red only what ended a turn", () => {
  const tools = [bad("a", "ls nope", "Exit code 1"), bad("z", "deploy now", "Exit code 2")];
  const render = (isError: boolean, over: { running?: boolean; mood?: "stopped"; calls?: ToolCall[] } = {}) => {
    const calls = over.calls ?? tools;
    const messages: ChatState["messages"] = [
      { id: "u", role: "user", text: "go", toolIds: [] },
      { id: "m", role: "assistant", text: "on it", toolIds: calls.map((c) => c.id) },
    ];
    const base = emptyView();
    const view: ChatView ={ ...base, chat: { ...base.chat, messages, tools: Object.fromEntries(calls.map((c) => [c.id, c])) }, footers: [{ afterId: "m", costUsd: 0, durationMs: 10, isError }] };
    return renderToStaticMarkup(<ChatThread view={view} earlier={{ items: [], before: null, loading: false, error: null }} onLoadEarlier={() => {}} hasTranscript={false} pending={[]} onDismissPending={() => {}} running={over.running ?? false} crew={{ speaker: CLAUDE_SPEAKER, mood: over.mood }} />);
  };
  test("a turn that went on: no red, only notes", () => {
    const html = render(false);
    expect(html).toContain("2 notes");
    expect(html).not.toContain("1 failed");
    expect(html).not.toContain("deploy now");
  });
  test("a turn that failed on its last call: that one is red", () => {
    const html = render(true);
    expect(html).toContain("1 failed");
    expect(html).toContain("1 note<");
    expect(html).toContain("deploy now");
    expect(html).not.toContain("ls nope");
  });
  test("a failed turn whose last call worked has no red call", () => {
    expect(render(true, { calls: [tools[0]!, bash("ok", "echo")] })).not.toContain("1 failed");
  });
  test("a turn still running or stopped by the owner is not called failed", () => {
    expect(render(true, { running: true })).not.toContain("1 failed");
    expect(render(true, { mood: "stopped" })).not.toContain("1 failed");
  });
});

describe("worker panel steps", () => {
  const step = { kind: "tool" as const, id: "s", name: "Bash", input: "ls", result: "Exit code 1", isError: true, ts: null };
  test("an error is a grey note with its reason; the one that stopped the worker is red", () => {
    const note = renderToStaticMarkup(<WorkerStep s={step} />);
    expect(note).toContain("ended with code 1");
    expect(note).not.toContain(RED);
    const failed = renderToStaticMarkup(<WorkerStep s={step} failed />);
    expect(failed).toContain("failed");
    expect(failed).toContain(RED);
  });
});
