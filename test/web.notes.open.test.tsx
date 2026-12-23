import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RecDetail, Recording, RecSegment } from "../src/notes/notes.rec.types.ts";
import type { Note, SpokenPassage } from "../src/notes/notes.types.ts";
import { NoteActions } from "../src/web/components/notes.actions.tsx";
import { NoteBody, openingTab, tabsOf, wordCount } from "../src/web/components/notes.body.tsx";
import { dayAndTime, NoteTags } from "../src/web/components/notes.pane.tsx";
import { canRewrite, hasAudio, type PlayerState } from "../src/web/components/recording.panel.tsx";
import { hitsOf, OriginalText, originalText, rowAt, textFileName, textRows, TextTools } from "../src/web/components/recording.text.tsx";
import { useNoteActions } from "../src/web/lib/notes.actions.use.ts";
import { keepRecording, withSpoken, type OpenNote } from "../src/web/lib/notes.open.use.ts";
import { tracksOf } from "../src/web/lib/rec.cut.ts";

const T0 = Date.UTC(2026, 11, 22, 7, 0);
const noop = () => undefined;
const html = renderToStaticMarkup;
const plain = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'");
const text = (el: Parameters<typeof html>[0]) => plain(html(el));
const act = { pinned: false, historyOpen: false, busy: false, onPin: noop, onHistory: noop, onSummarise: noop, onCopyLink: noop, onPromote: noop, onTrash: noop };
const seg = (n: number, over: Partial<RecSegment> = {}): RecSegment =>
  ({ n, mime: "audio/webm", at: T0 + (n - 1) * 30_000, ms: 30_000, bytes: 1000, parts: 10, closed: true, cut: "pause", state: "done", tries: 1, text: `words of part ${n}`, usd: 0.002, ...over });
const detail = (rec: Partial<Recording> = {}, over: Partial<RecDetail> = {}): RecDetail => ({
  recording: { v: 1, note: "note000001", project: "_global", state: "ready", startedAt: "", lastAt: "", endedAt: null, ended: "owner", segs: [seg(1), seg(2), seg(3)], why: null, audio: "kept", overCap: false, trashedAt: null, summary: { state: "done", hash: "h", usd: 0.05 }, ...rec },
  seconds: 724, bytes: 5 * 1024 * 1024, usd: 0.056, price: { provider: "OpenRouter", usdPerHour: 0.27 }, ...over,
});
const player = (d: RecDetail | null, over: Partial<PlayerState> = {}): PlayerState =>
  ({ tracks: d ? tracksOf(d.recording.segs) : [], total: 90_000, pos: 0, playing: false, loading: false, speed: 1, error: null, toggle: noop, seek: noop, setSpeed: noop, ...over });
const noFind = { query: "", setQuery: noop, hits: [], at: 0, step: noop };

describe("actions of the open note", () => {
  const block = (out: string, label: string) => new RegExp(`role="menu" aria-label="${label}"[^>]*>(.*?)</div>`).exec(out)![1]!;
  test("Pin is in sight; the rest is under More, and Move to trash stands apart in red", () => {
    const out = html(<NoteActions {...act} />);
    expect(out.slice(0, out.indexOf("popover="))).toContain('aria-label="Pin"');
    const more = block(out, "More actions"), remove = block(out, "Remove");
    for (const label of ["History", "Summarise with manager", "Copy link", "Make a research file", "Make a plan"]) expect(more).toContain(label);
    expect(more).not.toContain("trash");
    expect(plain(remove)).toBe("|Move to trash|");
    expect(remove).toContain("text-tone-danger-fg");
    const pinned = html(<NoteActions {...act} pinned />);
    expect(pinned).toContain('aria-label="Unpin"');
    expect(pinned).toContain('aria-pressed="true"');
  });
  test("a recorded note is not sent to a manager; its summary can be written again", () => {
    const out = text(<NoteActions {...act} rewrite={{ disabled: false, onClick: noop }} />);
    expect(out).toContain("Write the summary again");
    expect(out).not.toContain("Summarise with manager");
    expect([canRewrite(detail()), canRewrite(detail({ state: "writing" })), canRewrite(null)]).toEqual([true, false, false]);
  });
  test("Delete audio only while there is audio", () => {
    expect(text(<NoteActions {...act} />)).not.toContain("Delete audio");
    expect(text(<NoteActions {...act} deleteAudio={{ disabled: false, onClick: noop }} />)).toContain("Delete audio|Text and summary stay");
    expect([hasAudio(detail()), hasAudio(detail({ audio: "deleted" })), hasAudio(detail({ state: "recording" })), hasAudio(null)]).toEqual([true, false, false, false]);
  });
});

describe("tabs", () => {
  const labels = (n: Parameters<typeof tabsOf>[0], s = 0) => tabsOf(n, s).map((t) => t.label);
  test("by kind: a recording, a voice note, a typed note", () => {
    expect(labels({ recording: { seconds: 724, state: "ready" }, kind: "recording" }, 724)).toEqual(["Summary", "Original text · 12 min"]);
    expect(labels({ kind: "voice" })).toEqual(["Note", "Original text"]);
    expect(labels({ kind: "text" })).toEqual([]);
    expect(labels({})).toEqual([]);
  });
  test("opens on the summary, or on the original text while there is no summary", () => {
    const none = { state: "none", hash: null, usd: null } as const;
    expect(openingTab({ seconds: 9, state: "ready" }, detail())).toBe("note");
    for (const state of ["writing", "summarising", "waiting", "held", "ready"] as const) expect(openingTab({ seconds: 9, state }, detail({ state, summary: none }))).toBe("original");
    expect(openingTab({ seconds: 9, state: "writing" }, null)).toBe("original");
    expect(openingTab({ seconds: 9, state: "ready" }, null)).toBe("note");
    expect(openingTab({ seconds: 9, state: "recording" }, detail({ state: "recording", summary: none }))).toBe("note"); // nothing to read yet, and he may want to write
    expect(openingTab(undefined, null)).toBe("note");
  });
});

describe("the body, on the page and in the floating window", () => {
  const note = (over: Partial<Note>): Note => ({ id: "note000001", project: "_global", path: "a.md", title: "Talk", tags: [], pinned: false, template: "none", created: "2026-12-22T07:00:00Z", updated: "2026-12-22T07:00:00Z", body: "one two", etag: "e", ...over });
  const body = (n: Note, d: RecDetail | null, privacy: boolean | undefined, inPanel = false) => {
    const open: OpenNote = { note: n, body: n.body, title: n.title, loading: false, loadError: null, save: "saved", saveError: null, rev: 1, edit: noop, flush: async () => true, adopt: noop, reload: async () => undefined, keepMine: async () => undefined, keepSpoken: async () => undefined };
    return html(<NoteBody open={open} note={n} rec={{ detail: d, error: null, busy: false, refresh: noop, act: noop, fix: async () => undefined }} privacy={privacy} onProblem={noop} inPanel={inPanel} />);
  };
  const recorded = note({ kind: "recording", recording: { seconds: 724, state: "ready" } });
  const spoken: SpokenPassage[] = [{ at: T0, text: "secret words" }];
  test("a recording: player, tabs, the summary in front, both panels labelled", () => {
    const out = body(recorded, detail(), false);
    expect(out).toContain('aria-label="Player"');
    expect(out).toMatch(/aria-selected="true"[^>]*>Summary</);
    expect(out).toContain("Original text · 12 min");
    expect(out.match(/role="tabpanel"/g)).toHaveLength(2);
    expect(out).toContain('aria-label="Talk"');
  });
  test("no summary yet: the original text is on screen", () => {
    const out = body(recorded, detail({ state: "writing", summary: { state: "none", hash: null, usd: null } }), false);
    expect(out).toMatch(/aria-selected="true"[^>]*>Original text/);
    expect(out).toContain("words of part 1");
  });
  test("a typed note has no player and no tabs; the tools come only while he writes", () => {
    const out = body(note({ kind: "text" }), null, false);
    for (const absent of ['role="tablist"', 'aria-label="Player"', 'role="toolbar"', 'role="tabpanel"']) expect(out).not.toContain(absent);
    expect(plain(out)).toContain("2 words");
  });
  test("the page's row sticks under the top bar, the window's at its top", () => {
    expect(body(recorded, detail(), false)).toContain("top-12");
    expect(body(recorded, detail(), false, true)).toContain("top-0");
  });
  test.each([[true, false], [true, true], [undefined, false], [undefined, true]] as const)("privacy %p (window: %p): no word that was said, no player, no mic", (privacy, inPanel) => {
    for (const out of [body(recorded, detail(), privacy, inPanel), body(note({ kind: "voice", spoken }), null, privacy, inPanel), body({ ...recorded, spoken }, detail({ state: "writing", summary: { state: "none", hash: null, usd: null } }), privacy, inPanel)]) {
      for (const absent of ["words of part", "secret words", 'aria-label="Talk"']) expect(out).not.toContain(absent);
    }
    if (privacy) expect(body(recorded, null, privacy, inPanel)).toContain("The recording is hidden in privacy mode.");
  });
});

describe("the original text", () => {
  const view = (d: RecDetail | null, over: Partial<Parameters<typeof OriginalText>[0]> = {}) => {
    const spoken = over.spoken;
    return <OriginalText detail={d} error={null} recorded={!!d} spoken={spoken} rows={textRows(d, spoken)} player={player(d)} find={noFind} hidden={false} readOnly={false} busy={false} onRetry={noop} {...over} />;
  };
  test("a line per part with the time it starts at; repeated words once; holes named", () => {
    const d = detail({ segs: [
      seg(1, { cut: "hard", text: "we ship on Friday" }), seg(2, { at: T0 + 29_000, text: "on Friday if the tests pass" }),
      seg(3, { at: T0 + 20 * 60_000, state: "failed", text: null }), seg(4, { at: T0 + 20 * 60_000 + 30_000, state: "silent", text: null }),
    ] });
    expect(text(view(d))).toMatch(/\|0:00\|we ship on Friday\|0:30\|if the tests pass\|Not recorded \d\d:\d\d-\d\d:\d\d\|0:59\|This part could not be written\.\|Try again\|/);
    const out = html(view(d));
    expect(out).toContain('aria-label="Play from 0:30"');
    expect(out).toMatch(/title="Said at \d\d:\d\d"/);
  });
  test("still writing: the finished lines, then how far it is", () => {
    const segs = Array.from({ length: 62 }, (_, i) => seg(i + 1, i < 14 ? {} : { state: "new", text: null }));
    const out = text(view(detail({ state: "writing", segs })));
    expect(out).toContain("words of part 14|");
    expect(out).not.toContain("part 15");
    expect(out).toContain("|14 of 62 parts written|");
  });
  test("a part that failed: Play and Try again with audio, neither without; Try again waits while the text is being written", () => {
    const segs = [seg(1), seg(2, { state: "failed", text: null })];
    expect(html(view(detail({ segs })))).toContain('aria-label="Play from 0:30"');
    const gone = html(view(detail({ segs, audio: "deleted" })));
    expect(gone).toContain("This part could not be written.");
    expect(gone).not.toContain("Try again");
    expect(text(view(detail({ segs, state: "writing" })))).not.toContain("Try again");
    expect(text(view(detail({ segs }), { readOnly: true }))).not.toContain("Try again");
  });
  test("deleted audio: the text and its times stay, but there is nothing to click", () => {
    const out = html(view(detail({ audio: "deleted" }, { bytes: 0 })));
    expect(plain(out)).toContain("|0:30|words of part 2|");
    expect(plain(out)).toContain("Audio deleted");
    expect(out).not.toContain("<button");
  });
  test("no words, nothing yet, and a recording that can't be read each say so", () => {
    expect(text(view(detail({ segs: [seg(1, { state: "silent", text: null })] })))).toContain("No words were heard in this recording.");
    const fresh = [seg(1, { state: "new", text: null })];
    expect(text(view(detail({ state: "recording", segs: fresh })))).toContain("The original text appears here after Stop.");
    expect(text(view(detail({ state: "held", segs: fresh })))).toContain("Choose Write the text above");
    expect(text(view(null, { recorded: true, error: "The host is off." }))).toContain("The original text could not be read: The host is off.");
  });
  test("privacy mode: one sentence and nothing else", () => {
    expect(text(view(detail(), { hidden: true }))).toBe("|The recording is hidden in privacy mode.|");
    expect(text(view(null, { hidden: true, spoken: [{ at: T0, text: "secret words" }] }))).toBe("|What you said is hidden in privacy mode.|");
  });
  test("what the owner spoke is shown unchanged, also under a recording; words are text, never HTML", () => {
    const spoken = [{ at: T0, text: "uh  buy <b>milk</b>" }];
    const out = html(view(null, { spoken }));
    expect(out).toContain("uh  buy &lt;b&gt;milk&lt;/b&gt;");
    expect(text(view(detail(), { spoken }))).toContain("|Spoken into the note|");
    expect(html(view(detail({ segs: [seg(1, { text: "<img src=x onerror=alert(1)>" })] })))).not.toContain("<img");
  });
  test("following: the line that plays is marked; a pause between words marks none", () => {
    const d = detail({ segs: [seg(1), seg(2, { state: "silent", text: null }), seg(3)] });
    expect(html(view(d, { player: player(d, { playing: true, pos: 61_000 }) }))).toMatch(/data-row="part-3" aria-current="true"/);
    expect(html(view(d))).not.toContain("aria-current");
    expect([0, 29_999, 30_000, 60_000, 90_000].map((ms) => rowAt(textRows(d), ms))).toEqual(["part-1", "part-1", null, "part-3", null]);
  });
  test("search: every place in reading order, the one he is at stands out; lines without words don't count", () => {
    const d = detail({ segs: [seg(1, { text: "Part one, part two" }), seg(2, { state: "failed", text: null }), seg(3, { text: "a PART" })] });
    const rows = textRows(d, [{ at: T0, text: "my part" }]);
    const hits = hitsOf(rows, "part");
    expect(hits).toEqual([{ key: "part-1", nth: 0 }, { key: "part-1", nth: 1 }, { key: "part-3", nth: 0 }, { key: "spoken-1", nth: 0 }]);
    expect(hitsOf(rows, "  ")).toEqual([]);
    const out = html(view(d, { find: { ...noFind, query: "part", hits, at: 1 } }));
    expect(out.match(/<mark/g)).toHaveLength(3);
    expect(out).toMatch(/<mark data-on="" [^>]*>part<\/mark> two/);
    expect(text(<TextTools find={{ ...noFind, query: "part", hits, at: 1 }} text={() => ""} title="" />)).toContain("|2 of 4|");
    expect(text(<TextTools find={{ ...noFind, query: "zebra" }} text={() => ""} title="" />)).toContain("|No matches|");
  });
  test("Copy and Download take all of it with the times, under a safe file name", () => {
    const all = originalText(detail({ segs: [seg(1)] }), [{ at: T0, text: "and this" }]);
    expect(all).toMatch(/^\d\d:\d\d words of part 1\n\n.+ \d\d:\d\d and this$/);
    expect(originalText(null)).toBe("");
    expect([textFileName("Plan: a/b\n<c>"), textFileName("../.."), textFileName(" ")]).toEqual(["Plan a b c.txt", "Original text.txt", "Original text.txt"]);
  });
});

describe("moving the open note to the trash", () => {
  test("the page is told which note went, so it can offer Undo; a note with unsaved changes stays", async () => {
    const realFetch = globalThis.fetch, calls: string[] = [], gone: unknown[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL) => { calls.push(String(url)); return Response.json({ write: true, token: "t", ok: true }); }) as unknown as typeof fetch;
    const trash = async (saved: boolean) => {
      const open = { note: { id: "n1" }, title: "Plan", body: "one", flush: async () => saved } as unknown as OpenNote;
      let run: (() => Promise<void>) | undefined;
      const Probe = () => { run = useNoteActions({ open, cwd: undefined, chat: undefined, onTrashed: (n) => gone.push(n) }).trash; return null; };
      html(<Probe />);
      await run!();
    };
    try {
      await trash(false);
      expect(gone).toEqual([]);
      await trash(true);
    } finally { globalThis.fetch = realFetch; }
    expect(calls.filter((c) => c.includes("trash"))).toEqual(["/api/notes/n1/trash"]);
    expect(gone).toEqual([{ id: "n1", title: "Plan", excerpt: "one" }]);
  });
});

describe("around the text", () => {
  test("an answer to a save keeps the kind and what was spoken; a passage makes a typed note a voice note", () => {
    const said = [{ at: 1, text: "a" }];
    const a = { id: "n1", title: "a", kind: "voice", spoken: said } as Note;
    expect(keepRecording(a, { id: "n1", title: "b" } as Note)).toMatchObject({ title: "b", kind: "voice", spoken: said });
    expect(keepRecording(a, { id: "n2" } as Note).spoken).toBeUndefined();
    expect(withSpoken({ id: "n1", kind: "text" } as Note, { at: 2, text: "b" })).toMatchObject({ kind: "voice", spoken: [{ at: 2, text: "b" }] });
    expect(withSpoken({ ...a, recording: { seconds: 5, state: "ready" } }, { at: 2, text: "b" })).toMatchObject({ kind: "recording", spoken: [...said, { at: 2, text: "b" }] });
  });
  test("words are counted without markdown marks; days read as people say them", () => {
    expect(wordCount("## Plan\n\n- [ ] call *Budi* at 9\n\n---")).toBe(5);
    const now = new Date(2026, 11, 23, 10, 0).getTime(), at = (y: number, m: number, d: number) => new Date(y, m, d, 9, 5).toISOString();
    expect(dayAndTime(at(2026, 11, 23), now)).toMatch(/^Today 09.05/);
    expect(dayAndTime(at(2026, 11, 22), now)).toMatch(/^Yesterday 09.05/);
    expect(dayAndTime(at(2025, 11, 22), now)).toContain("2025");
    expect(dayAndTime("nope", now)).toBe("");
  });
  test("tags are chips he can remove; in a read-only note they are only shown", () => {
    const out = html(<NoteTags tags={["work"]} readOnly={false} onChange={noop} />);
    expect(out).toContain('aria-label="Remove #work"');
    expect(html(<NoteTags tags={["work"]} readOnly onChange={noop} />)).not.toContain("<button");
  });
});
