import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { PREVIEW_SANDBOX, PreviewTab } from "../src/web/components/workspace.preview.tsx";
import { fileFromUrl, LOG_MAX, parsePreviewMessage, previewOrigin, pushLog, type PreviewInfo } from "../src/web/lib/workspace.preview.ts";

// test-only fixtures
const info: PreviewInfo = { id: "p1", kind: "port", target: 5173, port: 9001, state: "up", hmr: true };
const origin = previewOrigin(info, "localhost");
const frame = {};
const good = { cm: "preview", v: 1, kind: "error", text: "boom", source: { url: "http://localhost:9001/src/App.tsx?t=1", line: 4, col: 2 } };

describe("preview messages", () => {
  test("accepted from the preview's window and origin", () => {
    expect(parsePreviewMessage({ data: good, source: frame, origin }, frame, origin)).toMatchObject({ kind: "error", text: "boom", source: { line: 4 } });
  });
  test("ignored from another origin, another window, or with no frame", () => {
    expect(parsePreviewMessage({ data: good, source: frame, origin: "http://evil.test" }, frame, origin)).toBeNull();
    expect(parsePreviewMessage({ data: good, source: {}, origin }, frame, origin)).toBeNull();
    expect(parsePreviewMessage({ data: good, source: null, origin }, null, origin)).toBeNull();
  });
  test("ignored when the shape is not the plan's", () => {
    for (const data of [null, "x", { ...good, v: 2 }, { ...good, kind: "eval" }, { ...good, cm: "other" }, { ...good, text: 1 }]) expect(parsePreviewMessage({ data, source: frame, origin }, frame, origin)).toBeNull();
  });
});

describe("fileFromUrl", () => {
  test("static URLs map to project files; / is the entry and a folder is its index", () => {
    expect(fileFromUrl("http://localhost:9000/css/site.css")).toBe("css/site.css");
    expect(fileFromUrl("http://localhost:9000/", "index.html")).toBe("index.html");
    expect(fileFromUrl("http://localhost:9000/docs/", null)).toBe("docs/index.html");
    expect(fileFromUrl("http://localhost:9000/", null)).toBeNull();
  });
  test("Vite module URLs drop the ?t= stamp", () => {
    expect(fileFromUrl("http://localhost:9001/src/App.tsx?t=1733900000000")).toBe("src/App.tsx");
    expect(fileFromUrl("/src/a%20b.ts?t=1#x")).toBe("src/a b.ts");
  });
  test("internal and unsafe paths are not project files", () => {
    for (const u of ["http://h/@vite/client", "http://h/__cm/preview.js", "http://h/node_modules/.vite/deps/react.js", "http://h/a%2F..%2Fb", "http://h/%E0%A4%A"]) expect(fileFromUrl(u)).toBeNull();
  });
});

test("the console keeps 500 entries, newest last", () => {
  let log: number[] = [];
  for (let i = 0; i < LOG_MAX + 25; i++) log = pushLog(log, i);
  expect(log).toHaveLength(500);
  expect(log[0]).toBe(25);
  expect(log.at(-1)).toBe(524);
});

describe("PreviewTab", () => {
  beforeEach(() => { (globalThis as any).location = { hostname: "localhost" }; });
  afterEach(() => { delete (globalThis as any).location; });
  const pv = (items: PreviewInfo[]) => ({ detect: null, items, error: null, add: async () => null, remove: async () => {}, refresh: () => {} });
  const html = (items: PreviewInfo[]) => renderToString(createElement(PreviewTab, { pv: pv(items), entry: null, onError: () => {}, onOpenFile: () => {}, onAsk: () => {} }));
  test("renders a sandboxed iframe on the preview's own origin, with widths and Open in new tab", () => {
    const out = html([info]);
    expect(out).toContain(`sandbox="${PREVIEW_SANDBOX}"`);
    expect(out).toContain('src="http://localhost:9001/"');
    for (const w of ["Fill", "390", "768", "1280"]) expect(out).toContain(`>${w}<`);
    expect(out).toContain('target="_blank"');
    expect(out).toContain("Preview is up");
    expect(out).toContain("lucide-server");
  });
  test("a down preview shows no iframe; with no targets it says so", () => {
    expect(html([{ ...info, state: "down" }])).not.toContain("<iframe");
    expect(html([])).toContain("Nothing to preview yet");
  });
});
