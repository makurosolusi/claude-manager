import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { renderToStaticMarkup } from "react-dom/server";
import type { RecDetail, RecSegment, Recording } from "../src/notes/notes.rec.types.ts";
import type { Note, SpokenPassage } from "../src/notes/notes.types.ts";
import { NoteBody } from "../src/web/components/notes.body.tsx";
import { NOTE_FORMAT, saidIn, saidPlugin, saidStep, type SaidMark } from "../src/web/components/notes.editor.entry.ts";
import { NoteItems } from "../src/web/components/notes.items.tsx";
import { withFixed, type PlayerState } from "../src/web/components/recording.panel.tsx";
import { fixStep, fixText, lineKey, NO_FIX, OriginalText, saidOf, textRows, type FixEvent } from "../src/web/components/recording.text.tsx";
import { allNotice, makeEach, useNoteActions } from "../src/web/lib/notes.actions.use.ts";
import type { OpenNote } from "../src/web/lib/notes.open.use.ts";
import { actionItems } from "../src/web/lib/notes.view.ts";

// Wave 2 of the open note: a corrected line, the time behind a bullet, opening at a line, and all tasks at once.

const T0 = Date.UTC(2026, 11, 22, 7, 0);
const noop = () => undefined;
const html = renderToStaticMarkup;
const plain = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const seg = (n: number, over: Partial<RecSegment> = {}): RecSegment =>
  ({ n, mime: "audio/webm", at: T0 + (n - 1) * 30_000, ms: 30_000, bytes: 1000, parts: 10, closed: true, cut: "pause", state: "done", tries: 1, text: `words of part ${n}`, usd: 0.002, ...over });
const detail = (rec: Partial<Recording> = {}): RecDetail => ({
  recording: { v: 1, note: "note000001", project: "_global", state: "ready", startedAt: "", lastAt: "", endedAt: null, ended: "owner", segs: [seg(1), seg(2), seg(3)], why: null, audio: "kept", overCap: false, trashedAt: null, summary: { state: "done", hash: "h", usd: 0.05 }, ...rec },
  seconds: 90, bytes: 1000, usd: 0.056, price: null,
});
const player: PlayerState = { tracks: [], total: 90_000, pos: 0, playing: false, loading: false, speed: 1, error: null, toggle: noop, seek: noop, setSpeed: noop };
const fixed = detail({ segs: [seg(1), seg(2, { text: "we ship on fried day", fixed: "we ship on Friday" })] });

describe("fixing a misheard line", () => {
  const view = (d: RecDetail | null, over: Partial<Parameters<typeof OriginalText>[0]> = {}) => html(
    <OriginalText detail={d} error={null} recorded={!!d} spoken={over.spoken} rows={textRows(d, over.spoken)} player={player} find={{ query: "", setQuery: noop, hits: [], at: 0, step: noop }}
      hidden={false} readOnly={false} busy={false} onRetry={noop} onFix={async () => undefined} {...over} />);

  test("every line with words can be fixed from the keyboard; a part without words can't, nor what was spoken into a note", () => {
    const out = view(detail({ segs: [seg(1), seg(2, { state: "failed", text: null })] }));
    expect(out.match(/<button[^>]*aria-label="Fix this line, 0:00"/g)).toHaveLength(1);
    expect(out.match(/Fix this line/g)!.length).toBe(2); // its name and its tooltip
    expect(view(null, { spoken: [{ at: T0, text: "my words" }] })).not.toContain("Fix this line");
    expect(view(detail(), { onFix: undefined })).not.toContain("Fix this line");
  });
  test("a corrected line shows the correction, says so, and has the way back", () => {
    const out = plain(view(fixed));
    expect(out).toContain("|we ship on Friday|corrected|Show original|Undo|");
    expect(out).not.toContain("fried day");
    expect(out.match(/corrected/g)).toHaveLength(1);
  });
  test("while he edits, his text stands in a field in place of the line: no click in it can start the audio", () => {
    const out = view(detail(), { drafts: new Map([["part-2", "my better words"]]) });
    expect(out).toMatch(/<textarea[^>]*aria-label="Correct the line at 0:30"[^>]*>my better words<\/textarea>/);
    expect(plain(out)).not.toContain("words of part 2");
    expect(plain(out)).toContain("|Save|Cancel|");
    expect(plain(out)).toContain("words of part 1");
  });
  test("an error keeps what he typed; only saving or Esc ends the editing", () => {
    const run = (...events: FixEvent[]) => events.reduce(fixStep, NO_FIX);
    const typed: FixEvent[] = [{ type: "edit", text: "old" }, { type: "edit", text: "new words" }, { type: "send" }];
    expect(run(...typed)).toEqual({ draft: "new words", busy: true, error: null });
    expect(run(...typed, { type: "failed", why: "The host is off." })).toEqual({ draft: "new words", busy: false, error: "The host is off." });
    expect(run(...typed, { type: "failed", why: "x" }, { type: "edit", text: "new words!" })).toMatchObject({ draft: "new words!", error: null });
    expect(run(...typed, { type: "close" })).toEqual(NO_FIX);
  });
  test("what is sent: one line; nothing when nothing changed; null when he typed the original again", () => {
    const [plainRow, fixedRow] = [textRows(detail())[0]!, textRows(fixed)[1]!];
    expect(fixText(plainRow, "  new\nwords ")).toEqual({ text: "new words" });
    expect(fixText(plainRow, "words of part 1 ")).toBeNull();
    expect(fixText(plainRow, "  ")).toBeNull();
    expect(fixText(fixedRow, "we ship on Friday")).toBeNull();
    expect(fixText(fixedRow, "we ship on fried day")).toEqual({ text: null });
  });
  test("the answer of the host changes that line only", () => {
    const d = withFixed(detail(), 2, "better");
    expect(textRows(d).map((r) => r.kind === "text" && [r.text, r.original])).toEqual([["words of part 1", undefined], ["better", "words of part 2"], ["words of part 3", undefined]]);
    expect(withFixed(d, 2, null)).toEqual(detail());
  });
});

describe("the time behind a bullet of the summary", () => {
  // It ends with a list, as every summary with tasks does: the editor would like a paragraph after that one.
  const MD = "# Talk\n\nBudget was agreed\n\n- Budget was agreed\n- Launch moves to May\n- Budget was agreed\n\n## Action items\n\n- [ ] Send the offer (Ana) (T-5)\n- [x] Call Budi";
  const mark = (text: string, n: number): SaidMark => ({ text, n, label: `about 0:${n}0`, title: "" });
  const marks = [mark("Budget was agreed", 1), mark("Budget was agreed", 3), mark("Send the offer (Ana)", 4), mark("Not there", 5)];
  // The document and markdown of the real editor, with the plugin on a bare state: there is no screen here to mount it on.
  const editor = new Editor({ element: null, content: MD, contentType: "markdown", extensions: NOTE_FORMAT });
  const plugin = saidPlugin(noop);
  const bare = EditorState.create({ doc: editor.state.doc, plugins: [...editor.extensionManager.plugins, plugin] });
  const start = bare.apply(saidStep(bare, marks));
  const shown = (s: EditorState) => saidIn(s).map((p) => [s.doc.resolve(p.pos).parent.textContent, p.mark.n]);
  /** Where the words of the first bullet (or heading) that starts with `words` start. */
  const at = (s: EditorState, words: string) => {
    const found: number[] = [];
    s.doc.descendants((node, pos, parent) => { if (node.isTextblock && node.textContent.startsWith(words) && (parent !== s.doc || node.type.name === "heading")) found.push(pos + 1); });
    return found[0]!;
  };

  test("only bullets get one; the same words twice get theirs in order; a task that became a card keeps it", () => {
    expect(shown(start)).toEqual([["Budget was agreed", 1], ["Budget was agreed", 3], ["Send the offer (Ana) (T-5)", 4]]);
    expect(shown(bare)).toEqual([]);
  });
  test("a note opened again after the first of two equal bullets was edited: the second keeps its own time", () => {
    const later = [mark("Budget was agreed", 1), mark("Launch moves to May", 2), mark("Budget was agreed", 3)];
    const s = bare.apply(bare.tr.insertText("Big ", at(bare, "Budget")));
    expect(shown(s.apply(saidStep(s, later)))).toEqual([["Launch moves to May", 2], ["Budget was agreed", 3]]);
  });
  test("a time button is never in the saved markdown, nor in the text he copies, and showing it is not an edit", () => {
    const drawn = plugin.props.decorations!.call(plugin, start) as DecorationSet;
    expect(drawn.find()).toHaveLength(3);
    const step = saidStep(bare, marks);
    expect(step.docChanged).toBe(false);
    expect(start.doc.eq(bare.doc)).toBe(true);
    const md = (s: EditorState) => editor.markdown!.serialize(s.doc.toJSON());
    expect(md(start)).toBe(editor.getMarkdown());
    expect(md(start)).not.toContain("about");
    expect(start.doc.slice(0, start.doc.content.size).content.textBetween(0, start.doc.content.size, "\n")).not.toContain("about");
  });
  test("it goes as soon as he edits that bullet, and the others keep their own", () => {
    let s = start.apply(start.tr.insertText("Big ", at(start, "Budget")));
    expect(shown(s)).toEqual([["Budget was agreed", 3], ["Send the offer (Ana) (T-5)", 4]]); // not handed on to the second one
    s = s.apply(s.tr.insertText("x", at(s, "Send") + 5));
    expect(shown(s)).toEqual([["Budget was agreed", 3]]);
    s = s.apply(s.tr.insertText("Our ", at(s, "Talk")));
    expect(shown(s)).toEqual([["Budget was agreed", 3]]);
    s = s.apply(s.tr.split(at(s, "Budget was") + "Budget was agreed".length, 2)); // Enter at its end starts a new bullet
    expect(shown(s)).toEqual([["Budget was agreed", 3]]);
    s = s.apply(s.tr.insertText(" too", at(s, "Budget was") + "Budget was agreed".length));
    expect(shown(s)).toEqual([]);
  });
  test("a source points to its first line with words; without one, or on an old summary, there is nothing", () => {
    const rows = textRows(detail({ segs: [seg(1), seg(2, { state: "failed", text: null }), seg(3, { text: "word ".repeat(60).trim() })] }));
    const [a, ...rest] = saidOf(rows, [{ text: "A", segs: [2, 3] }, { text: "B", segs: [2] }]);
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ text: "A", n: 3, label: "about 1:00" });
    expect(a!.title).toMatch(/^word word .*…$/);
    expect(a!.title.length).toBeLessThan(130);
    expect(saidOf(rows, undefined)).toEqual([]);
  });
});

describe("opening at a line", () => {
  const body = (over: Partial<Note>, d: RecDetail | null, line?: string, privacy = false) => {
    const note: Note = { id: "note000001", project: "_global", path: "a.md", title: "Talk", tags: [], pinned: false, template: "none", created: "", updated: "", body: "one", etag: "e", ...over };
    const open: OpenNote = { note, body: note.body, title: note.title, loading: false, loadError: null, save: "saved", saveError: null, rev: 1, edit: noop, flush: async () => true, adopt: noop, reload: async () => undefined, keepMine: async () => undefined, keepSpoken: async () => undefined };
    return html(<NoteBody open={open} note={note} rec={{ detail: d, error: null, busy: false, refresh: noop, act: noop, fix: async () => undefined }} privacy={privacy} onProblem={noop} at={line ? { line } : undefined} />);
  };
  const recorded: Partial<Note> = { kind: "recording", recording: { seconds: 90, state: "ready" } };
  const spoken: SpokenPassage[] = [{ at: T0, text: "first words" }];
  test("a recording or voice note opens on its original text; without `at` nothing changes; a typed note has none", () => {
    expect(body(recorded, detail(), "2")).toMatch(/aria-selected="true"[^>]*>Original text/);
    expect(body(recorded, detail())).toMatch(/aria-selected="true"[^>]*>Summary/);
    expect(body({ kind: "voice", spoken }, null, "v1")).toMatch(/aria-selected="true"[^>]*>Original text/);
    expect(body({ kind: "text" }, null, "v1")).not.toContain('role="tablist"');
  });
  test("a recorded note that was also spoken into: `v1` is its first passage, `1` its first segment, and both are lines on screen", () => {
    const rows = textRows(detail(), spoken);
    expect(rows.find((r) => r.key === lineKey("v1"))).toMatchObject({ kind: "spoken", text: "first words" });
    expect(rows.find((r) => r.key === lineKey("1"))).toMatchObject({ kind: "text", n: 1 });
    expect(body({ ...recorded, spoken }, detail(), "v1")).toContain(`data-row="${lineKey("v1")}"`);
  });
  test("the note offers Fix this line on a recording, and nothing of it in privacy mode", () => {
    expect(body(recorded, detail(), "2")).toContain("Fix this line");
    const hidden = body(recorded, detail(), "2", true);
    expect(hidden).not.toContain("Fix this line");
    expect(hidden).not.toContain("words of part");
  });
});

describe("all action items at once", () => {
  const items = actionItems("- [ ] Call the bank\n- [ ] Send the file\n- [x] Done already\n- [ ] A card (T-52)\n- [ ] Book a room");
  const view = (list = items, canMake = true) => html(<NoteItems items={list} canMake={canMake} onMake={async () => undefined} onMakeAll={async () => undefined} taskHref={() => "#"} />);
  test("offered for two or more open lines that are no tasks yet, with their number; he sees them before he says yes", () => {
    const out = view();
    expect(plain(out)).toContain("|Make all 3 tasks|");
    const dialog = plain(/<dialog.*<\/dialog>/s.exec(out)![0]);
    for (const t of ["Call the bank", "Send the file", "Book a room"]) expect(dialog).toContain(t);
    for (const t of ["Done already", "A card"]) expect(dialog).not.toContain(t);
    expect(view(items.slice(1))).toContain("Make all 2 tasks");
    expect(view(items.slice(2))).not.toContain("Make all");
    expect(view(items, false)).toMatch(/<button[^>]*disabled[^>]*>Make all 3 tasks/);
  });
  test("one after another; a failure stops nothing and is named with its reason", async () => {
    let running = 0;
    const seen: string[] = [];
    const r = await makeEach(items.slice(0, 2).concat(items[4]!), async (key) => {
      expect(++running).toBe(1);
      await Bun.sleep(1);
      running--;
      seen.push(key);
      if (key === "send-the-file") throw new Error("The board is off.");
    }, (e) => (e as Error).message);
    expect(seen).toEqual(["call-the-bank", "send-the-file", "book-a-room"]);
    expect(r).toEqual({ made: 2, failed: [{ text: "Send the file", why: "The board is off." }] });
    expect(allNotice(r)).toEqual({ tone: "danger", text: 'Made 2 of 3 tasks. Not made: "Send the file" (The board is off.)' });
    expect(allNotice({ made: 3, failed: [] })).toEqual({ tone: "success", text: "Made 3 tasks." });
  });
  test("the note is saved first and read once at the end, also when one failed; what he typed meanwhile is not read over", async () => {
    const real = globalThis.fetch, log: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      const item = /items\/([^/]+)\/task/.exec(String(url))?.[1];
      if (item) log.push(item);
      return item === "send-the-file" ? Response.json({ error: "no" }, { status: 500 }) : Response.json({ write: true, token: "t", task: { id: 7 } });
    }) as unknown as typeof fetch;
    const all = async (saves: boolean[]) => {
      log.length = 0;
      const open = { note: { id: "n1" }, flush: async () => { log.push("save"); return saves.shift()!; }, reload: async () => { log.push("read"); } } as unknown as OpenNote;
      let run: ((list: typeof items) => Promise<void>) | undefined;
      const Probe = () => { run = useNoteActions({ open, cwd: "p", chat: undefined, onTrashed: noop }).makeAllTasks; return null; };
      html(<Probe />);
      await run!(items.slice(0, 2));
      return [...log];
    };
    try {
      expect(await all([true, true])).toEqual(["save", "call-the-bank", "send-the-file", "save", "read"]);
      expect(await all([true, false])).toEqual(["save", "call-the-bank", "send-the-file", "save"]);
      expect(await all([false])).toEqual(["save"]);
    } finally { globalThis.fetch = real; }
  });
});
