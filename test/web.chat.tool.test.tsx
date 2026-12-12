import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DiffBlock, OUTPUT_FOLD_LINES, OutputBlock } from "../src/web/components/chat.tool.blocks.tsx";
import { ToolGroup } from "../src/web/components/chat.tool.group.tsx";
import { diffOf, groupSummary, toolLine } from "../src/web/lib/chat.tool.line.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";

const call = (name: string, input: object, over: Partial<ToolCall> = {}): ToolCall => ({ id: `${name}-${Math.random()}`, name, input, status: "done", ...over });

describe("toolLine", () => {
  test("Bash is the command itself, in mono, with the description as title", () => {
    expect(toolLine(call("Bash", { command: "bun test\necho hi", description: "Run tests" }))).toEqual({ text: "bun test", mono: true, title: "Run tests" });
  });
  test("Read, Edit and Write show the last path part, with counts for changes", () => {
    expect(toolLine(call("Read", { file_path: "/a/b/src/x.ts" }))).toMatchObject({ text: "Read x.ts", title: "/a/b/src/x.ts" });
    expect(toolLine(call("Read", { file_path: "/a/b/src/x.ts", offset: 10, limit: 5 }), false).text).toBe("Read src/x.ts lines 10–14");
    const old = Array.from({ length: 3 }, (_, i) => `o${i}`).join("\n");
    const next = Array.from({ length: 12 }, (_, i) => `n${i}`).join("\n");
    expect(toolLine(call("Edit", { file_path: "/p/a.ts", old_string: old, new_string: next }))).toMatchObject({ text: "Edited a.ts", added: 12, removed: 3 });
    expect(toolLine(call("Write", { file_path: "/p/a.ts", content: "a\nb" }))).toMatchObject({ text: "Wrote a.ts", added: 2 });
  });
  test("hidePaths keeps the full path out of the title", () => {
    expect(toolLine(call("Read", { file_path: "/a/b/x.ts" }), true).title).toBeUndefined();
  });
  test("Grep counts files from the preview once done; Glob counts lines", () => {
    expect(toolLine(call("Grep", { pattern: "foo" }, { preview: "Found 23 files\na\nb" })).text).toBe('Searched for "foo" in 23 files');
    expect(toolLine(call("Grep", { pattern: "foo", path: "/r/src" }, { status: "running" })).text).toBe('Searched for "foo" in src');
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
    const html = renderToStaticMarkup(<ToolGroup tools={four} />);
    expect(html).toContain("Ran 4 commands");
    expect(html).toContain("1 failed");
    expect(html).toContain("ls bad");
    expect(html).toContain("ls live");
    expect(html).toContain("Waiting for output…");
    expect(html).not.toContain("ls one");
    expect(html).toContain("text-tone-danger-fg");
    expect(html).toContain("motion-safe:animate-spin");
  });
  test("open: every row, in one divided list", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={four} defaultOpen />);
    expect(html).toContain("ls one");
    expect(html).toContain("ls two");
    expect(html).toContain("divide-y");
  });
  test("a single call is just its row, no group header", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call("Bash", { command: "ls solo" })]} />);
    expect(html).toContain("ls solo");
    expect(html).not.toContain("Ran a command");
    expect(renderToStaticMarkup(<ToolGroup tools={[]} />)).toBe("");
  });
  test("a finished row shows its duration and a done icon", () => {
    const html = renderToStaticMarkup(<ToolGroup tools={[call("Read", { file_path: "/a/x.ts" }, { startedAt: 0, endedAt: 3000 })]} />);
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
    expect(renderToStaticMarkup(<ToolGroup tools={[edit]} />)).toContain("bg-tone-success-bg/40");
    expect(renderToStaticMarkup(<ToolGroup tools={[call("Bash", { command: "echo hi" }, { preview: "hi" })]} />)).toContain("bash");
  });
});
