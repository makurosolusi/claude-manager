import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { FileView, MdEntry } from "../src/server/claude.types.ts";
import { MdCard } from "../src/web/components/claude.md.card.tsx";
import { extractOutline } from "../src/web/components/claude.md.outline.tsx";
import { Preview } from "../src/web/components/claude.md.preview.tsx";
import { MemoryList } from "../src/web/components/claude.memory.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { saveMemory, undoSave } from "../src/web/lib/claude.api.ts";
import { MAX_DIFF_CELLS, diffLines } from "../src/web/lib/line.diff.ts";
import { switchAction } from "../src/web/lib/md.guard.ts";

// test-only fixtures
const noop = () => {};
const file = (over: Partial<FileView> = {}): FileView => ({ id: "f", text: "# A\nbody", etag: "e1", editable: true, masked: false, reason: null, ...over });
const card = (canEdit: boolean, text = "# A\nbody") => renderToStaticMarkup(<MdCard file={file()} text={text} canEdit={canEdit} busy={false} kept={false} onText={noop} onSave={noop} onDiscard={noop} />);

describe("diffLines", () => {
  test("marks added and removed lines", () => {
    expect(diffLines("a\nb\nc", "a\nc\nd")).toEqual([{ op: " ", text: "a" }, { op: "-", text: "b" }, { op: " ", text: "c" }, { op: "+", text: "d" }]);
  });
  test("identical text has no changes", () => expect(diffLines("x\ny", "x\ny")!.every((l) => l.op === " ")).toBe(true));
  test("returns null above the cell guard", () => {
    const big = Array.from({ length: Math.ceil(Math.sqrt(MAX_DIFF_CELLS)) + 1 }, (_, i) => String(i)).join("\n");
    expect(diffLines(big, big)).toBeNull();
  });
});

describe("Preview", () => {
  test("renders <script> as text", () => {
    const h = renderToStaticMarkup(<Preview text={"<script>alert(1)</script>"} />);
    expect(h).not.toContain("<script>");
    expect(h).toContain("&lt;script&gt;");
  });
  test("supports each element", () => {
    const h = renderToStaticMarkup(<Preview text={"# T\n\npara **b** *i* `c`\n\n- one\n- two\n\n1. first\n\n```\ncode here\n```\n\n[ok](https://x.dev) [bad](javascript:alert(1))"} />);
    for (const s of ["<h1", "<p>", "<strong>b</strong>", "<em>i</em>", "<code", "<ul", "<ol", "<pre", "code here", 'rel="noopener noreferrer"', 'href="https://x.dev"']) expect(h).toContain(s);
    expect(h).not.toContain("javascript:alert(1)\"");
    expect(h).not.toContain('href="javascript');
  });
});

describe("card icons", () => {
  test("the outline heading has its icon; unsaved changes is a pen, not a dot", () => {
    const changed = card(true, "# A\nchanged");
    expect(changed).toContain("lucide-list-tree");
    expect(changed).toMatch(/lucide-pen-line[^>]*>.*?<\/svg>Unsaved changes/);
    expect(card(true)).not.toContain("lucide-pen-line");
  });
});

describe("extractOutline", () => {
  test("levels 1 to 3 only, skipping fenced code", () => {
    const o = extractOutline("# A\n## B\n#### D\n```\n# not\n```\n### C");
    expect(o.map((x) => [x.level, x.text, x.line])).toEqual([[1, "A", 0], [2, "B", 1], [3, "C", 6]]);
  });
});

describe("guard and undo", () => {
  test("switchAction asks only when leaving a different file dirty", () => {
    expect(switchAction(true, "a", "b")).toBe("ask");
    expect(switchAction(false, "a", "b")).toBe("open");
    expect(switchAction(true, "a", "a")).toBe("open");
    expect(switchAction(true, null, "b")).toBe("open");
  });
  describe("undoSave", () => {
    const real = globalThis.fetch;
    afterEach(() => { globalThis.fetch = real; resetSession(); });
    test("writes the previous text with the etag from the save response", async () => {
      const calls: { init: RequestInit }[] = [];
      globalThis.fetch = (async (_u: unknown, init: RequestInit) => { calls.push({ init }); return Response.json(file({ etag: "e3" })); }) as never;
      await undoSave(saveMemory, "/p", "f", "old text", { etag: "e2" });
      const { init } = calls.at(-1)!;
      expect((init.headers as Record<string, string>)["If-Match"]).toBe("e2");
      expect(JSON.parse(init.body as string)).toEqual({ id: "f", text: "old text" });
    });
  });
});

describe("views", () => {
  const entry = (flags: string[]): MdEntry => ({ id: "m", kind: "claude-md", name: "CLAUDE.md", scope: "user", path_display: "~/CLAUDE.md", bytes: 10, lines: 1, description: null, flags, editable: false });
  test("file list never shows a raw flag token", () => {
    const h = renderToStaticMarkup(<MemoryList entries={[entry(["outside-project", "too-large", "weird-new"])]} readOnly={false} selected={null} onOpen={noop} />);
    for (const raw of ["outside-project", "too-large", "weird-new"]) expect(h).not.toContain(raw);
    expect(h).toContain("Outside this project");
  });
  test("read-only card has no Save, Discard or Diff", () => {
    const h = card(false);
    for (const s of ["Save file", "Discard", "Diff", "Unsaved"]) expect(h).not.toContain(s);
    expect(h).toContain("readOnly");
  });
  test("editable card shows actions and the unsaved dot only when changed", () => {
    expect(card(true)).toContain("Save file");
    expect(card(true)).not.toContain("Unsaved changes");
    expect(card(true, "# A\nchanged")).toContain("Unsaved changes");
  });
});
