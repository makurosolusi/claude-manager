import { describe, expect, test } from "bun:test";
import { acceptSelection, EXCLUDED_SELECTOR, SELECT_SOURCE_ATTR, type Closest } from "../src/web/lib/selection.filter.ts";
import {
  askMessage, clippingBody, COPY_FAILED_NOTE, COPY_ON_SELECT_KEY, copySelection, quoteInsert, quoteMarkdown, readCopyOnSelect, taskDraft, writeCopyOnSelect,
} from "../src/web/lib/selection.actions.ts";
import { TASK_TITLE_MAX } from "../src/tasks/tasks.types.ts";

/** An element that is inside the given selectors (by exact selector string). */
const el = (inside: string[]): Closest => ({ closest: (sel: string) => (inside.includes(sel) ? {} : null) });
const SOURCE = `[${SELECT_SOURCE_ATTR}]`;

describe("selection filter", () => {
  test("accepts text inside a source region and trims it", () => {
    expect(acceptSelection("  hello  ", [el([SOURCE]), el([SOURCE])])).toBe("hello");
  });
  test("rejects fewer than 2 characters", () => {
    expect(acceptSelection(" a ", [el([SOURCE])])).toBeNull();
    expect(acceptSelection("ab", [el([SOURCE])])).toBe("ab");
  });
  test("rejects outside a source region, with no ends, or when an end is missing", () => {
    expect(acceptSelection("hello", [el([])])).toBeNull();
    expect(acceptSelection("hello", [])).toBeNull();
    expect(acceptSelection("hello", [el([SOURCE]), null])).toBeNull();
  });
  test("rejects the editor, terminal, inputs and contenteditable at either end", () => {
    for (const c of [".monaco-editor", ".xterm", "input", "textarea", "[contenteditable]:not([contenteditable='false'])"]) expect(EXCLUDED_SELECTOR).toContain(c);
    expect(acceptSelection("hello", [el([SOURCE, EXCLUDED_SELECTOR])])).toBeNull();
    expect(acceptSelection("hello", [el([SOURCE]), el([SOURCE, EXCLUDED_SELECTOR])])).toBeNull();
  });
});

describe("action payloads", () => {
  test("quote puts > before every line, blank lines included", () => {
    expect(quoteMarkdown("one\n\ntwo")).toBe("> one\n>\n> two");
    expect(quoteInsert("one")).toBe("> one\n\n");
  });
  test("ask: About this, the quote, then the prompt when given", () => {
    expect(askMessage("x y", "why?")).toBe("About this:\n> x y\n\nwhy?");
    expect(askMessage("x y", "  ")).toBe("About this:\n> x y");
  });
  test("task: first non-empty line is the title (cut at the limit), the text is the body", () => {
    expect(taskDraft("\n  Fix login \nmore")).toEqual({ title: "Fix login", body: "\n  Fix login \nmore" });
    expect(taskDraft("a".repeat(TASK_TITLE_MAX + 50)).title).toHaveLength(TASK_TITLE_MAX);
  });
  test("note: a new clipping is the quote; an existing note gets it appended after a blank line", () => {
    expect(clippingBody("hi there")).toBe("> hi there\n");
    expect(clippingBody("hi there", "first\n\n")).toBe("first\n\n> hi there\n");
  });
});

describe("copy on select setting", () => {
  const store = (v: string | null) => ({ getItem: () => v });
  test("F26: is off by default and when storage is unreadable, so a selection never replaces what he copied", () => {
    expect(readCopyOnSelect(store(null))).toBe(false);
    expect(readCopyOnSelect({ getItem: () => { throw new Error("blocked"); } })).toBe(false);
  });
  test("a stored choice stays as it was, on or off; writing round-trips", () => {
    expect([readCopyOnSelect(store("on")), readCopyOnSelect(store("off"))]).toEqual([true, false]);
    const data = new Map<string, string>();
    writeCopyOnSelect(false, { setItem: (k, v) => void data.set(k, v) });
    expect(data.get(COPY_ON_SELECT_KEY)).toBe("off");
    writeCopyOnSelect(true, { setItem: () => { throw new Error("blocked"); } });
  });
});

describe("clipboard", () => {
  test("a successful write is ok and gets the text", async () => {
    let got = "";
    expect(await copySelection("abc", { writeText: async (t) => { got = t; } })).toEqual({ ok: true });
    expect(got).toBe("abc");
  });
  test("a refused write or a missing clipboard answers with a note and never throws", async () => {
    expect(await copySelection("abc", { writeText: () => Promise.reject(new Error("denied")) })).toEqual({ ok: false, note: COPY_FAILED_NOTE });
    expect(await copySelection("abc", { writeText: () => { throw new Error("denied"); } })).toEqual({ ok: false, note: COPY_FAILED_NOTE });
    expect(await copySelection("abc", undefined)).toEqual({ ok: false, note: COPY_FAILED_NOTE });
  });
});
