import { describe, expect, test } from "bun:test";
import { CircleHelp, ListTodo } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { toolIcon } from "../src/web/lib/icon.map.ts";
import { DiffBlock, OUTPUT_FOLD_LINES, OutputBlock } from "../src/web/components/chat.tool.blocks.tsx";
import { ToolGroup } from "../src/web/components/chat.tool.group.tsx";
import { copyOf, diffOf, groupSummary, toolLine } from "../src/web/lib/chat.tool.line.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";

const call = (name: string, input: object, over: Partial<ToolCall> = {}): ToolCall => ({ id: `${name}-${Math.random()}`, name, input, status: "done", ...over });

describe("toolLine", () => {
  test("Bash is the command itself, in mono, with the description as title", () => {
    expect(toolLine(call("Bash", { command: "bun test\necho hi", description: "Run tests" }))).toEqual({ text: "bun test", mono: true, title: "Run tests" });
  });
  test("Read, Edit and Write show the last path part, with counts for changes", () => {
    expect(toolLine(call("Read", { file_path: "/a/b/src/x.ts" }))).toMatchObject({ text: "Read src/x.ts", title: "/a/b/src/x.ts" });
    expect(toolLine(call("Read", { file_path: "/a/b/src/x.ts", offset: 10, limit: 5 })).text).toBe("Read src/x.ts lines 10–14");
    const old = Array.from({ length: 3 }, (_, i) => `o${i}`).join("\n");
    const next = Array.from({ length: 12 }, (_, i) => `n${i}`).join("\n");
    expect(toolLine(call("Edit", { file_path: "/p/a.ts", old_string: old, new_string: next }))).toMatchObject({ text: "Edited p/a.ts", added: 12, removed: 3 });
    expect(toolLine(call("Write", { file_path: "/p/a.ts", content: "a\nb" }))).toMatchObject({ text: "Wrote p/a.ts", added: 2 });
  });
  test("hidePaths shows the last part only and keeps the full path out of the title", () => {
    const l = toolLine(call("Read", { file_path: "/a/b/x.ts" }), true);
    expect(l.title).toBeUndefined();
    expect(l.text).toBe("Read x.ts");
  });
  test("Grep counts files from the preview once done; Glob counts lines", () => {
    expect(toolLine(call("Grep", { pattern: "foo" }, { preview: "Found 23 files\na\nb" })).text).toBe('Searched for "foo" in 23 files');
    expect(toolLine(call("Grep", { pattern: "foo", path: "/r/src" }, { status: "running" })).text).toBe('Searched for "foo" in r/src');
    expect(toolLine(call("Glob", { pattern: "*.ts" }, { preview: "a.ts\nb.ts" })).text).toBe("Found 2 files matching *.ts");
  });
  test("web, todo and brain tools read as sentences", () => {
    expect(toolLine(call("WebFetch", { url: "https://example.com/a/b" })).text).toBe("Fetched example.com");
    expect(toolLine(call("WebSearch", { query: "bun" })).text).toBe('Searched the web for "bun"');
    expect(toolLine(call("TodoWrite", { todos: [1, 2, 3] })).text).toBe("Updated the to-do list (3 items)");
    expect(toolLine(call("mcp__cm__brain_add", { text: "Use bun\nmore" })).text).toBe("Saved a brain note: Use bun");
    expect(toolLine(call("mcp__cm__brain_edit", {})).text).toBe("Edited a brain note");
    expect(toolLine(call("mcp__srv__lookup", { query: "q" })).text).toBe("lookup (srv) q");
    expect(toolLine(call("Mystery", { path: "/x" })).text).toBe("Mystery /x");
  });
  test("a question and a plan read as words with their own icon, a failed one never as a success", () => {
    expect(toolLine(call("AskUserQuestion", {})).text).toBe("Asked you a question");
    expect(toolLine(call("ExitPlanMode", {})).text).toBe("Showed you its plan");
    expect([toolIcon("AskUserQuestion"), toolIcon("ExitPlanMode")]).toEqual([CircleHelp, ListTodo]);
    setCurrentLang("id");
    try {
      expect(toolLine(call("AskUserQuestion", {})).text).toBe("Bertanya kepada Anda");
      expect(toolLine(call("ExitPlanMode", {}, { status: "error" })).text).toBe("Gagal menunjukkan rencananya");
    } finally {
      setCurrentLang("en");
    }
  });
});

describe("groupSummary", () => {
  test("sentence, failed count and the span", () => {
    const tools = [...[1, 2, 3, 4].map((n) => call("Bash", { command: `c${n}` }, { startedAt: 1000 * n, endedAt: 1000 * n + 500 })), call("mcp__cm__brain_add", { text: "x" }, { status: "error", startedAt: 9000, endedAt: 13_000 })];
    expect(groupSummary(tools)).toEqual({ text: "Ran 4 commands, used brain_add", failed: 1, running: 0, ms: 12_000 });
  });
  test("no span when a start is missing; a running call counts to now", () => {
    expect(groupSummary([call("Bash", {}), call("Bash", {}, { startedAt: 1 })]).ms).toBeNull();
    expect(groupSummary([call("Bash", {}, { status: "running", startedAt: 1000 })], 6000)).toMatchObject({ running: 1, ms: 5000 });
  });
});

describe("ToolGroup", () => {
  const four = [
    call("Bash", { command: "ls one" }), call("Bash", { command: "ls two" }),
    call("Bash", { command: "ls bad" }, { status: "error", preview: "boom" }), call("Bash", { command: "ls live" }, { status: "running" }),
  ];
  test("collapsed: the header, plus the failed and running rows only", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={four} failedId={four[2]!.id} />);
    expect(html).toContain("4 work steps");
    expect(html).toContain('title="Ran 4 commands"');
    expect(html).toContain("1 failed");
    expect(html).toContain("ls bad");
    expect(html).toContain("ls live");
    expect(html).toContain("Waiting for output…");
    expect(html).not.toContain("ls one");
    expect(html).toContain("text-tone-danger-fg");
    expect(html).toContain('aria-label="Running a command"');
  });
  test("open: every row, in one quiet list without lines", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={four} defaultOpen />);
    expect(html).toContain("ls one");
    expect(html).toContain("ls two");
    expect(html).not.toMatch(/divide-y|border-border/);
  });
  test("a single call opened on purpose is just its row; an empty group draws nothing", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call("Bash", { command: "ls solo" })]} defaultOpen />);
    expect(html).toContain("ls solo");
    expect(html).not.toContain("work step");
    expect(renderToStaticMarkup(<ToolGroup tools={[]} />)).toBe("");
  });
  test("a finished row shows its duration and a done icon", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call("Read", { file_path: "/a/x.ts" }, { startedAt: 0, endedAt: 3000 })]} defaultOpen />);
    expect(html).toContain("3s");
    expect(html).toContain('aria-label="done"');
    expect(html).toContain('aria-label="Copy"');
  });
});

describe("blocks", () => {
  test("OutputBlock folds long output with Show all, and notes a cut preview", () => {
    const long = Array.from({ length: OUTPUT_FOLD_LINES + 8 }, (_, i) => `line${i}`).join("\n");
    const html = renderToStaticMarkup(<OutputBlock text={long} error={false} />);
    expect(html).toContain(`Show all (${OUTPUT_FOLD_LINES + 8} lines)`);
    expect(html).not.toContain(`line${OUTPUT_FOLD_LINES}<`);
    expect(renderToStaticMarkup(<OutputBlock text="short" error={false} />)).not.toContain("Show all");
    expect(renderToStaticMarkup(<OutputBlock text={"x".repeat(2048)} error />)).toContain("Output cut at 2 KB");
    expect(renderToStaticMarkup(<OutputBlock text="bad" error />)).toContain("text-tone-danger-fg");
  });
  test("DiffBlock tints removed and added lines", () => {
    const html = renderToStaticMarkup(<DiffBlock diff={"-old\n+new\n same"} />);
    expect(html).toContain("bg-tone-danger-bg/40");
    expect(html).toContain("bg-tone-success-bg/40");
    expect(html).toContain("-old");
    expect(html).toContain("+new");
  });
  test("an opened Edit shows a diff, an opened Bash a bash code block", () => {
    const edit = call("Edit", { file_path: "/a.ts", old_string: "a", new_string: "b" });
    expect(diffOf(edit)).toBe("-a\n+b");
    expect(diffOf(call("Read", {}))).toBeNull();
    expect(renderToStaticMarkup(<ToolGroup tools={[edit]} defaultOpen />)).toContain("bg-tone-success-bg/40");
    expect(renderToStaticMarkup(<ToolGroup tools={[call("Bash", { command: "echo hi" }, { preview: "hi" })]} defaultOpen />)).toContain("bash");
  });
  test("an edit with no new lines shows only the removed count", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call("Edit", { file_path: "/p/a.ts", old_string: "a\nb", new_string: "" })]} defaultOpen />);
    expect(html).toContain("−2");
    expect(html).not.toContain("+0");
  });
  test("Copy gives the whole command, the diff, or the JSON input, never masked", () => {
    const long = `echo ${"x".repeat(400)} /Users/me/private/file`;
    expect(copyOf(call("Bash", { command: long }))).toBe(long);
    expect(copyOf(call("Edit", { file_path: "/a", old_string: "a", new_string: "b" }))).toBe("-a\n+b");
    expect(copyOf(call("Read", { file_path: "/a" }))).toBe('{\n  "file_path": "/a"\n}');
  });
  test("an opened row masks paths in its blocks under hidePaths only", () => {
    const t = call("Bash", { command: "cat /Users/me/private/file" });
    expect(renderToStaticMarkup(<ToolGroup tools={[t]} defaultOpen hidePaths />)).not.toContain("/Users/me/private/file");
    expect(renderToStaticMarkup(<ToolGroup tools={[t]} defaultOpen />)).toContain("/Users/me/private/file");
  });
  test("the whole header is one button with aria-expanded and a chevron", () => {
    const two = [call("Bash", { command: "a" }), call("Bash", { command: "b" })];
    const closed = renderToStaticMarkup(<ToolGroup tools={two} />);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain("lucide-chevron-right");
    expect(renderToStaticMarkup(<ToolGroup tools={two} defaultOpen />)).toContain('aria-expanded="true"');
    expect(renderToStaticMarkup(<ToolGroup tools={[two[0]!]} />)).toMatch(/<button[^>]*aria-expanded="false"/);
  });
});
