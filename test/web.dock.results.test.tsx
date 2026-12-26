// C11: what a chat made stands in one place beside it: its pages and documents with its pictures. Code stays with the changed files.
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFile, ChangeEntry } from "../src/host/shadow.types.ts";
import { ExpandedBody } from "../src/web/components/dock.expanded.body.tsx";
import { beside } from "../src/web/components/workspace.dock.cards.tsx";
import { imagesCount, imagesMeta, MadeFiles } from "../src/web/components/workspace.dock.images.tsx";
import { madeFiles } from "../src/web/lib/made.files.ts";

// test-only fixtures
const file = (path: string, status: ChangedFile["status"] = "added"): ChangedFile => ({ path, status, added: 1, removed: 0, binary: false });
const entry = (id: string, files: ChangedFile[], over: Partial<ChangeEntry> = {}): ChangeEntry => ({ id, kind: "turn", managerId: "m1", turnId: id, at: "", state: "done", files, added: 1, removed: 0, ...over });
const paths = (entries: ChangeEntry[]) => madeFiles(entries, "m1").map((f) => f.path);

test("the pages, documents and pictures its turns and helpers made, newest first, each once", () => {
  expect(paths([entry("3", [file("docs/report.html"), file("a.ts")]), entry("2", [file("docs/report.html"), file("plan.md", "modified")]), entry("1", [file("plan.md"), file("shot.PNG")], { kind: "worker" })]))
    .toEqual(["docs/report.html", "plan.md", "shot.PNG"]);
  expect(madeFiles([entry("1", [file("docs/a/report.html"), file("top.pdf")])], "m1")).toEqual([{ path: "docs/a/report.html", name: "report.html", folder: "docs/a" }, { path: "top.pdf", name: "top.pdf", folder: "" }]);
});
test("one that is gone, another chat's, his own save, a hidden folder's and an open turn's are not there", () => {
  expect(paths([entry("2", [file("a.md", "deleted")], { kind: "undo", managerId: null }), entry("1", [file("a.md")])])).toEqual([]);
  expect(paths([entry("1", [file("b.md")], { managerId: "m2" }), entry("2", [file("c.md")], { kind: "manual" }), entry("3", [file(".claude/x.md"), file("a/.tmp/y.md")]), entry("4", [file("d.md")], { state: "open" })])).toEqual([]);
});
test("the card's one line: the newest file's name, else how many pictures, else nothing yet", () => {
  const made = madeFiles([entry("2", [file("docs/report.html")]), entry("1", [file("old.md")])], "m1");
  const page = { managerId: "m1", n: 2, more: false };
  expect(imagesMeta(page, "m1", made)).toBe("report.html");
  expect(imagesMeta(page, "m1")).toBe("2 pictures");
  expect(beside(imagesMeta(page, "m1"), imagesCount(page, "m1"))).toBe("pictures");
  expect(imagesMeta({ ...page, n: 20, more: true }, "m1")).toBe("20+ pictures");
  expect(imagesMeta(page, "m2")).toBe("Nothing yet");
  expect(imagesMeta(null, "m1")).toBe("Nothing yet");
});
test("a name is text; five first; the large view has them too", () => {
  const files = madeFiles([entry("1", [file("<b>x</b>.md"), ...[1, 2, 3, 4, 5].map((n) => file(`f${n}.md`))])], "m1");
  const html = renderToStaticMarkup(createElement(MadeFiles, { files }));
  expect(html).toContain("&lt;b&gt;x&lt;");
  expect(html.match(/<li/g)).toHaveLength(5);
  const data = { run: { bots: [], shells: [], shellInfos: [] }, session: {}, board: null, onOpenBoard: () => {}, files: { managerId: "m1", refresh: 0, made: files } };
  expect(renderToStaticMarkup(createElement(ExpandedBody, { id: "files", data, files: { view: "grid", size: "medium", setView: () => {}, setSize: () => {} } } as never))).toContain('aria-label="Files made in this chat"');
});
