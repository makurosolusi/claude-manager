import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Note } from "../src/notes/notes.types.ts";
import { FloatNote } from "../src/web/components/notes.float.note.tsx";
import { ReminderAddForm } from "../src/web/components/reminders.float.list.tsx";
import { RemindersEmpty } from "../src/web/components/reminders.recent.tsx";
import { JobsEmptyState } from "../src/web/components/jobs.float.list.tsx";
import { PutAwayNote } from "../src/web/components/workspace.float.shell.tsx";
import { focusFirstField, TEXT_FIELD } from "../src/web/lib/first.field.ts";
import { createAutosave, type SaveState } from "../src/web/lib/notes.autosave.ts";
import { draftSaver, draftWaits, hasText, leaveNote, takeUnstored, type Unstored } from "../src/web/lib/notes.open.use.ts";
import { briefTemplates, exampleJobs }from "../src/web/lib/job.form.model.ts";
import { QUICK_EXAMPLES } from "../src/web/lib/reminder.form.model.ts";
import { FLOAT_AWAY_EVENT } from "../src/web/lib/workspace.floats.ts";
import { sayPutAway } from "../src/web/lib/workspace.floats.use.ts";

const noop = () => undefined;

describe("F12: a window opens with the cursor in its first field", () => {
  const box = (field: { focus: () => void } | null) => ({ asked: "", querySelector(sel: string) { this.asked = sel; return field; } });
  test("the first text field gets it", () => {
    let focused = 0;
    const b = box({ focus: () => { focused++; } });
    focusFirstField(b as never, false);
    expect([focused, b.asked]).toEqual([1, TEXT_FIELD]);
  });
  test("not on a touch screen, where the keyboard would jump up", () => {
    let focused = 0;
    focusFirstField(box({ focus: () => { focused++; } }) as never, true);
    expect(focused).toBe(0);
  });
  describe("a field that comes later", () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const had = { MutationObserver: g.MutationObserver, document: g.document };
    afterEach(() => { for (const [k, v] of Object.entries(had)) if (v === undefined) delete g[k]; else g[k] = v; });
    const late = (active: (b: unknown) => unknown) => {
      let changed = noop as () => void, stopped = false, focused = 0;
      g.MutationObserver = class { constructor(f: () => void) { changed = f; } observe() {} disconnect() { stopped = true; } };
      let field: { focus: () => void } | null = null;
      const b = { querySelector: () => field };
      g.document = { body: {}, activeElement: active(b) };
      const off = focusFirstField(b as never, false);
      field = { focus: () => { focused++; } };
      changed();
      off();
      return { focused, stopped };
    };
    test("gets the cursor while the focus still waits on the window", () => { expect(late((b) => b)).toEqual({ focused: 1, stopped: true }); });
    test("is left alone once he went elsewhere", () => { expect(late(() => ({}))).toEqual({ focused: 0, stopped: true }); });
  });
});

describe("F13: a new note is stored from its first letter", () => {
  const io = () => {
    const calls: string[] = [];
    const reply = (id: string, n: number) => ({ note: { id, title: "", body: "" } as Note, etag: `e${n}` });
    return { calls, createNote: async (a: object) => { calls.push(`create ${JSON.stringify(a)}`); return reply("n1", 1); }, saveNote: async (id: string, p: object, etag: string) => { calls.push(`save ${id} ${etag} ${JSON.stringify(p)}`); return reply(id, 2); } };
  };
  test("nothing is stored for an opened window or spaces", async () => {
    const fake = io();
    expect([hasText({}), hasText({ title: "  ", body: "\n" }), hasText({ title: "", body: "a" })]).toEqual([false, false, true]);
    expect(await draftSaver("_global", noop, fake)({ title: "" }, "*")).toEqual({ etag: "*" });
    expect(fake.calls).toEqual([]);
  });
  test("the first letter makes the note once; what follows changes that same note", async () => {
    const fake = io();
    const stored: string[] = [];
    const auto = createAutosave("*", { save: draftSaver("-proj", (n, first) => stored.push(`${n.id}:${first}`), fake), isConflict: () => false, anyVersion: "*", onState: noop, setTimer: () => 1, clearTimer: noop });
    auto.edit({ title: "C" });
    await auto.flush();
    auto.edit({ title: "Call" });
    await auto.flush();
    expect(fake.calls).toEqual(['create {"project":"-proj","title":"C"}', 'save n1 e1 {"title":"Call"}']);
    expect(stored).toEqual(["n1:true", "n1:false"]);
  });
  test("a failed first save keeps the words and tries again as a new note", async () => {
    const fake = io();
    let down = true;
    const createNote = async (a: object) => { if (down) throw new Error("off"); return fake.createNote(a); };
    const states: string[] = [];
    const auto = createAutosave("*", { save: draftSaver("_global", noop, { createNote, saveNote: fake.saveNote } as never), isConflict: () => false, anyVersion: "*", onState: (s) => states.push(s), setTimer: () => 1, clearTimer: noop });
    auto.edit({ body: "milk" });
    await auto.flush();
    down = false;
    auto.edit({ title: "Shop" });
    await auto.flush();
    expect(states).toContain("error");
    expect(fake.calls).toEqual(['create {"project":"_global","title":"Shop","body":"milk"}']);
  });
  test("words that could not be stored when the window closed are there when it opens again, also when the note changed since", async () => {
    const kept = new Map<string, Unstored>();
    const close = (state: SaveState, key: string, title: string) => leaveNote({ flush: async () => undefined, state: () => state, dispose: noop }, () => ({ key, title, body: "", etag: "e1" }), kept);
    await close("saved", "", "stored");
    await close("error", "", " ");
    expect(draftWaits(kept)).toBe(false);
    await close("error", "", "Buy milk");
    await close("error", "n1", "Plan");
    expect(draftWaits(kept)).toBe(true);
    expect(takeUnstored("", "e1", kept)).toMatchObject({ title: "Buy milk" });
    expect([draftWaits(kept), takeUnstored("", "e1", kept)]).toEqual([false, null]);
    expect(takeUnstored("n1", "e2", kept)).toEqual({ title: "Plan", body: "", etag: "e1", changed: true });
    await close("conflict", "n2", "Mine");
    expect(takeUnstored("n2", "e1", kept)).toMatchObject({ title: "Mine", etag: "e1", changed: false });
  });
  test("the window starts without a note id", () => {
    expect(renderToStaticMarkup(<FloatNote id={null} draft={{ project: "_global", onStored: noop }} onTitle={noop} />)).toContain("Loading the note");
  });
});

describe("F14: examples from daily life", () => {
  const CODE = /\b(PRs?|pull request|deploy|API|release|dependenc|commit|tests?|coder|bun|merge|repo|issues?)\b/i;
  test("no programmer words in Reminders and Schedule", () => {
    const said = [...QUICK_EXAMPLES, ...briefTemplates().flatMap((t) => [t.label, t.text]), ...exampleJobs().flatMap((x) => [x.title, x.text, x.form.brief ?? ""])];
    expect(said.filter((s) => CODE.test(s))).toEqual([]);
  });
  test("both windows show them", () => {
    expect(renderToStaticMarkup(<RemindersEmpty onExample={noop} />)).toContain("Call the bank tomorrow 9am");
    expect(renderToStaticMarkup(<JobsEmptyState onStart={noop} />)).toContain("Summarise the news every morning");
  });
});

describe("F15: the window another one replaced is put away, not lost", () => {
  test("it is said once per window, by name, with the way back", () => {
    const said: string[] = [];
    const win = { dispatchEvent: (e: Event) => { said.push(`${e.type}:${(e as CustomEvent<{ name: string }>).detail.name}`); return true; } };
    const once = new Set<never>();
    for (const n of ["notes", "notes", "jobs"] as const) sayPutAway(n, win as never, once as never);
    expect(said).toEqual([`${FLOAT_AWAY_EVENT}:notes`, `${FLOAT_AWAY_EVENT}:jobs`]);
    const html = renderToStaticMarkup(<PutAwayNote name="notes" onReopen={noop} onClose={noop} />);
    expect(html).toContain("Notes is put away. Nothing is lost.");
    expect(html).toContain("Show it again");
    expect(html).toContain('role="status"');
  });
  test("and it is true for a half-typed reminder", () => {
    const kept = { current: { text: "Call the bank", when: "tomorrow 9am" } };
    const html = renderToStaticMarkup(<ReminderAddForm onAdd={async () => true} busy={false} kept={kept} />);
    expect(html).toContain('value="Call the bank"');
    expect(html).toContain('value="tomorrow 9am"');
  });
});
