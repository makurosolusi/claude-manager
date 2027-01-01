import { describe, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { failedText, toolLine } from "../src/web/lib/chat.tool.line.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";

const call = (name: string, input: object, status: ToolCall["status"]): ToolCall => ({ id: `${name}-1`, name, input, status });

test("a step's own words are shown without the number of its request", () => {
  expect(toolLine(call("Bash", { command: "ls", description: "T-12: List the files" }, "done")).title).toBe("List the files");
});

describe("failed tool titles", () => {
  test("a failed brain note is not titled as saved", () => {
    const t = call("mcp__cm__brain_add", { text: "hello" }, "error");
    expect(toolLine(t).text).toBe("Couldn't save a brain note: hello");
    expect(toolLine({ ...t, status: "done" }).text).toBe("Saved a brain note: hello");
    expect(toolLine({ ...t, status: "running" }).text).toBe("Saved a brain note: hello");
  });

  test("every past-tense label has a failure form", () => {
    const f = (name: string, input: object) => toolLine(call(name, input, "error")).text;
    expect(f("Edit", { file_path: "/a/b/c.ts", new_string: "x", old_string: "y" })).toBe("Couldn't edit b/c.ts");
    expect(f("Write", { file_path: "/a/b/c.ts", content: "x" })).toBe("Couldn't write b/c.ts");
    expect(f("Read", { file_path: "/a/b/c.ts" })).toBe("Couldn't read b/c.ts");
    expect(f("WebFetch", { url: "https://x.dev/p" })).toBe("Couldn't fetch x.dev");
    expect(f("WebSearch", { query: "q" })).toBe('Couldn\'t search the web for "q"');
    expect(f("TodoWrite", { todos: [] })).toBe("Couldn't update the to-do list (0 items)");
    expect(f("KillShell", {})).toBe("Couldn't stop a shell");
    expect(f("mcp__cm__brain_search", {})).toBe("Couldn't look up brain notes");
    expect(f("mcp__cm__brain_update", {})).toBe("Couldn't edit a brain note");
  });

  test("an asked approval is said in words, and a failed one never reads as asked", () => {
    const t = call("mcp__cm__approve", {}, "done");
    expect(toolLine(t).text).toBe("Asked for your OK");
    expect(toolLine({ ...t, status: "error" }).text).toBe("Couldn't ask for your OK");
    setCurrentLang("id");
    expect(toolLine({ ...t, status: "error" }).text).toBe("Gagal meminta persetujuan");
    setCurrentLang("en");
  });

  test("verbs without a custom form fall back to Failed, commands stay as typed", () => {
    expect(failedText("Sent a message")).toBe("Couldn't send a message");
    expect(failedText("Revoked access")).toBe("Failed: Revoked access");
    expect(failedText("bun test")).toBe("bun test");
    expect(toolLine(call("Bash", { command: "Saved it" }, "error")).text).toBe("Saved it");
  });
});
