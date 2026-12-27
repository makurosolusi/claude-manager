// C11, T-1826: the Results card lists what the manager showed him, with titles; his pictures and the workbench files stand apart.
import { expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { listFor, attachmentsDb } from "../src/attachments/attachments.store.ts";
import type { ChangedFile, ChangeEntry } from "../src/host/shadow.types.ts";
import { MadeFiles, imagesCount, imagesMeta, notShown, pictureLabel, ResultsView, type ResultsTab } from "../src/web/components/workspace.dock.images.tsx";
import { madeFiles } from "../src/web/lib/made.files.ts";
import { documentTitle, mergeShown, noteOpened, openedName,openers, readableName, replyMentions, withOpened, type ShownResult } from "../src/web/lib/results.shown.ts";
import { heldKey, peek, resetStore, seed }from "../src/web/lib/api.store.ts";
import * as paths_ from "../src/web/lib/chat.paths.ts";
import * as lookup from "../src/web/lib/chat.paths.lookup.ts";
import { resolveMention } from "../src/web/lib/results.use.ts";

// test-only fixtures
const file = (path: string, status: ChangedFile["status"] = "added"): ChangedFile => ({ path, status, added: 1, removed: 0, binary: false });
const entry = (id: string, files: ChangedFile[], over: Partial<ChangeEntry> = {}): ChangeEntry => ({ id, kind: "turn", managerId: "m1", turnId: id, at: "", state: "done", files, added: 1, removed: 0, ...over });
const paths = (entries: ChangeEntry[]) => madeFiles(entries, "m1").map((f) => f.path);
const info = (real: string, preview: lookup.FileInfo["preview"] = "markdown"): lookup.FileInfo => ({ real, dir: false, size: 10, preview, open: false, project: "p", rel: real.replace(/^\/p\//, "") });
const row = (path: string, title: string): ShownResult => ({ path, info: info(`/p/${path}`), title });
const prefs = { view: "list" as const, size: "medium" as const, setView: () => {}, setSize: () => {} };
const made = madeFiles([entry("1", [file("docs/report.md"), file("changes/x.fixed.md")])], "m1");
const view = (p: { shown?: ShownResult[]; fromYou?: boolean; tool?: boolean; made?: typeof made; initial?: ResultsTab }) => renderToStaticMarkup(createElement(ResultsView, {
  files: { managerId: "m1", refresh: 0, made: p.made ?? [], root: "p", onOpenFile: () => {} }, shown: p.shown ?? [], fromYou: !!p.fromYou, tool: !!p.tool, prefs, initial: p.initial,
}));
const TAB = /role="tab"[^>]*><svg[^>]*class="lucide lucide-([\w-]+)[^>]*aria-hidden="true"[^>]*>.*?<\/svg>([^<]*)</g;
const tabs = (html: string) => [...html.matchAll(TAB)].map((m) => m[2]);

test("the pages, documents and pictures its turns and helpers made, newest first, each once", () => {
  expect(paths([entry("3", [file("docs/report.html"), file("a.ts")]), entry("2", [file("docs/report.html"), file("plan.md", "modified")]), entry("1", [file("plan.md"), file("shot.PNG")], { kind: "worker" })]))
    .toEqual(["docs/report.html", "plan.md", "shot.PNG"]);
  expect(madeFiles([entry("1", [file("docs/a/report.html"), file("top.pdf")])], "m1")).toEqual([{ path: "docs/a/report.html", name: "report.html", folder: "docs/a" }, { path: "top.pdf", name: "top.pdf", folder: "" }]);
});
test("one that is gone, another chat's, his own save, a hidden folder's and an open turn's are not there", () => {
  expect(paths([entry("2", [file("a.md", "deleted")], { kind: "undo", managerId: null }), entry("1", [file("a.md")])])).toEqual([]);
  expect(paths([entry("1", [file("b.md")], { managerId: "m2" }), entry("2", [file("c.md")], { kind: "manual" }), entry("3", [file(".claude/x.md"), file("a/.tmp/y.md")]), entry("4", [file("d.md")], { state: "open" })])).toEqual([]);
});

test("shown is what the replies name, newest first, with the link's words; his own messages and code are not", () => {
  const found = replyMentions([
    { role: "assistant", text: "See docs/old.md and src/a.ts.", at: 1 },
    { role: "user", text: "read docs/mine.md" },
    { role: "assistant", text: "Done: ![The new login page](~/shots/login.png), and [the plan](docs/plan.md).", at: 2 },
  ]);
  expect(found).toEqual([{ path: "~/shots/login.png", at: 2, caption: "The new login page" }, { path: "docs/plan.md", at: 2, caption: "the plan" }, { path: "docs/old.md", at: 1 }]);
  expect(withOpened(found, [{ path: "docs/plan.md", at: 9 }, { path: "docs/opened.md", at: 3 }]).map((m) => m.path)).toEqual(["docs/opened.md", "~/shots/login.png", "docs/plan.md", "docs/old.md"]);
});

test("a finished reply is parsed once: a new message parses only itself", () => {
  const messages = [{ role: "assistant" as const, text: "docs/a.md" }, { role: "assistant" as const, text: "docs/b.md" }];
  replyMentions(messages);
  const spy = spyOn(paths_, "splitPaths");
  try {
    expect(replyMentions([...messages, { role: "assistant" as const, text: "docs/c.md" }]).map((m) => m.path)).toEqual(["docs/c.md", "docs/b.md", "docs/a.md"]);
    expect(spy.mock.calls).toEqual([["docs/c.md"]]);
  } finally {
    spy.mockRestore();
  }
});

test("opening from the conversation counts as shown; opening from the card does not move the file", () => {
  const opened: string[] = [];
  const { conversation, card } = openers("open-test", (path) => opened.push(path));
  const noted = () => (peek(heldKey(openedName("open-test")))?.data as { path: string }[] | undefined)?.map((m) => m.path);
  card!("docs/other.md");
  expect(noted()).toBeUndefined();
  conversation!("docs/said.md");
  expect(noted()).toEqual(["docs/said.md"]);
  expect(opened).toEqual(["docs/other.md", "docs/said.md"]);
  resetStore();
});

test("a file opened after a reload goes on top of the kept list, once, within the limit; a kept value that is no list counts as empty", () => {
  const name = openedName("reload-test");
  const noted = () => (peek(heldKey(name))?.data as { path: string }[]).map((m) => m.path);
  const kept = Array.from({ length: 50 }, (_, i) => ({ path: `f${i}.md`, at: 1 }));
  seed([{ url: `cm:${name}`, path: name.split("?")[0]!, data: kept, okAt: 1 }]);
  noteOpened("reload-test", "f3.md");
  noteOpened("reload-test", "new.md");
  expect(noted().slice(0, 3)).toEqual(["new.md", "f3.md", "f0.md"]);
  expect([noted().length, new Set(noted()).size]).toEqual([50, 50]);
  resetStore();
  seed([{ url: `cm:${name}`, path: name.split("?")[0]!, data: { odd: true }, okAt: 1 }]);
  noteOpened("reload-test", "new.md");
  expect(noted()).toEqual(["new.md"]);
  resetStore();
});

test("a title is the document's first heading or <title>, else the name as words", () => {
  expect(documentTitle("a.md", "---\nx: 1\n---\n```\n# not this\n```\n# **Restart** plan\n")).toBe("Restart plan");
  expect(documentTitle("a.html", "<html><head><title>Sales &amp; costs</title>")).toBe("Sales & costs");
  expect(documentTitle("a.md", "no heading")).toBeNull();
  expect(readableName("changes/recover-after-restart.fixed.md")).toBe("Recover after restart fixed");
});

test("a mention becomes a row with its title; a missing file and a tool's folder do not; a picture takes the reply's words", async () => {
  const known: Record<string, lookup.FileInfo | null> = { "a/the-plan.pdf": info("/p/a/the-plan.pdf", "pdf"), "gone.md": null, ".claude/x.md": info("/p/.claude/x.md"), "shot.png": info("/p/shot.png", "image") };
  const spy = spyOn(lookup, "lookupPath").mockImplementation(async (_, path) => known[path] ?? null);
  try {
    expect((await resolveMention({ path: "a/the-plan.pdf" }, "p"))?.title).toBe("The plan");
    expect(await resolveMention({ path: "gone.md" }, "p")).toBeNull();
    expect(await resolveMention({ path: ".claude/x.md" }, "p")).toBeNull();
    expect((await resolveMention({ path: "shot.png", caption: "Login page" }, "p"))?.title).toBe("Login page");
  } finally {
    spy.mockRestore();
  }
});

const captions = (text: string) => replyMentions([{ role: "assistant" as const, text }]).map((m) => m.caption);
const SHOT = "/Users/x/.claude-manager/browser/shots/b-5fcdb4fc-137-2026-12-26T07-45-42-445Z.png";

test("a bare picture takes the words of its own line", () => {
  expect(captions(`Kartu baru di layar gelap: \`${SHOT}\``)).toEqual(["Kartu baru di layar gelap"]);
  expect(captions(`- **Halaman masuk** - ${SHOT}`)).toEqual(["Halaman masuk"]);
  expect(captions(`${"kata ".repeat(30)}${SHOT}`)[0]).toBe(`${"kata ".repeat(16).trim()}…`);
});

test("a picture alone on its line takes the line above; two under one sentence share it", () => {
  expect(captions(`Kartu baru di layar gelap:\n\n${SHOT}`)).toEqual(["Kartu baru di layar gelap"]);
  expect(captions("Sebelum dan sesudah:\n`/tmp/a.png`\n`/tmp/b.png`")).toEqual(["Sebelum dan sesudah", "Sebelum dan sesudah"]);
  expect(captions("Laporannya:\ndocs/report.md")).toEqual([undefined]);
});

test("a machine name with no words around it is called Picture or Recording; a readable name and a document keep theirs", async () => {
  expect(captions(SHOT)).toEqual([undefined]);
  const spy = spyOn(lookup, "lookupPath").mockImplementation(async (_root, p) => ({ ...info(p, p.endsWith(".png") ? "image" : p.endsWith(".webm") ? "video" : "pdf"), rel: null })); // outside the project, like a screenshot
  try {
    const title = async (path: string) => (await resolveMention({ path }, "p"))?.title;
    expect(await title(SHOT)).toBe("Picture");
    expect(await title("/tmp/17662000-9f3a2b.webm")).toBe("Recording");
    expect(await title("/tmp/login-page-2.png")).toBe("Login page 2");
    expect(await title("/tmp/2026-12-26.pdf")).toBe("2026 12 26");
  } finally {
    spy.mockRestore();
  }
});

test("rows from parts of the chat that are not loaded stay;a gone file leaves; a failed check keeps the row", () => {
  const held = [row("new.md", "New"), row("flaky.md", "Flaky"), row("older.md", "Older")];
  const out = mergeShown([{ path: "new.md" }, { path: "flaky.md" }], new Map([["new.md", null]]), held);
  expect(out.map((r) => r.title)).toEqual(["Flaky", "Older"]);
});

test("a made file that was shown is in Results with its title; one not shown is in Other", () => {
  const shown = [row("docs/report.md", "Weekly report")];
  expect(notShown(made, shown).map((f) => f.path)).toEqual(["changes/x.fixed.md"]);
  const results = view({ shown, made });
  expect(results).toContain("Weekly report");
  expect(results).not.toContain("x.fixed.md");
  const other = view({ shown, made, initial: "other" });
  expect(other).toContain("x.fixed.md");
  expect(other).not.toContain("report.md");
});

test("a choice with nothing in it is not offered", () => {
  expect(tabs(view({ shown: [row("a.md", "A")] }))).toEqual([]);
  expect(tabs(view({ shown: [row("a.md", "A")], fromYou: true }))).toEqual(["From managers", "From you"]);
  expect(tabs(view({ made }))).toEqual(["From managers", "Other"]);
  expect(view({ made })).toContain("Nothing shown yet");
  expect(tabs(view({ tool: true, fromYou: true }))).toEqual(["From managers", "From you", "Other"]);
  expect([...view({ tool: true, fromYou: true }).matchAll(TAB)].map((m) => m[1])).toEqual(["bot", "user-round", "folder-open"]);
});

test("the count is what was shown, and the closed line is the newest title, said nowhere else in the open card", () => {
  const shown = [row("a.md", "Newest thing"), row("b.md", "Older thing")];
  expect(imagesCount(shown.length)?.n).toBe(2);
  expect(imagesCount(0)).toBeUndefined();
  expect(imagesMeta(shown, true)).toBe("Newest thing");
  expect(imagesMeta([], true)).toBe("Nothing shown yet");
  expect(imagesMeta([], false)).toBe("Nothing yet");
  expect(view({ shown }).match(/>Newest thing</g)).toHaveLength(1);
});

test("his picture is named by his words and the time, never its file name", () => {
  const said = new Map([["u1", "[Image #1] why is the header broken on my phone today"]]);
  expect(pictureLabel({ kind: "user", uuid: "u1", at: 0 }, said)).toStartWith("why is the header broken on… · ");
  expect(pictureLabel({ kind: "user", uuid: "gone", at: 0 }, said)).not.toContain("image");
  expect(pictureLabel({ kind: "tool", uuid: "t", at: 0 }, said)).toStartWith("From a tool · ");
});

test("the list can be asked for his pictures or the tools' alone", () => {
  const db = attachmentsDb();
  const add = db.query("INSERT INTO message_attachments (manager_id, session_id, uuid, idx, sha, kind, by, at, mime, bytes) VALUES ('kind-test', 's', $u, 0, $sha, $kind, 'owner', 1, 'image/png', 1)");
  add.run({ u: "a", sha: "a".repeat(64), kind: "user" });
  add.run({ u: "b", sha: "b".repeat(64), kind: "tool" });
  const uuids = (kind?: "user" | "tool") => listFor("kind-test", { kind }).items.map((i) => i.uuid);
  expect([uuids("user"), uuids("tool"), uuids()]).toEqual([["a"], ["b"], ["a", "b"]]);
  db.run("DELETE FROM message_attachments WHERE manager_id = 'kind-test'");
});

test("a name is text; five first", () => {
  const files = madeFiles([entry("1", [file("<b>x</b>.md"), ...[1, 2, 3, 4, 5].map((n) => file(`f${n}.md`))])], "m1");
  const html = renderToStaticMarkup(createElement(MadeFiles, { files }));
  expect(html).toContain("&lt;b&gt;x&lt;");
  expect(html.match(/<li/g)).toHaveLength(5);
});
