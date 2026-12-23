import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HEARD_CHARS } from "../src/notes/notes.heard.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { openNotesIndex } from "../src/notes/notes.index.ts";
import { appendPart, finishRecording, fixSegment, recordingsRoot, saveSegmentText, stagePart, startRecording } from "../src/notes/notes.rec.store.ts";
import type { NotesListArgs, NotesPage } from "../src/notes/notes.types.ts";
import { addSpoken } from "../src/notes/notes.voice.ts";
import { createNote } from "../src/notes/notes.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date(Date.UTC(2026, 11, 18, 10, 0, 0));
const home = () => process.env.CLAUDE_MANAGER_HOME!;
let dispose = () => {};
afterEach(() => { dispose(); dispose = () => {}; });

const note = (title: string, body = "typed\n", project = "_global", tags: string[] = []) => createNote({ project, title, body, tags }, NOW).id;
/** An ended recording of `id` whose segments have these texts; null: could not be written. */
function record(id: string, ...texts: (string | null)[]): void {
  startRecording({ note: id, project: "_global" }, NOW.getTime(), () => null);
  texts.forEach((_, i) => appendPart({ note: id, seg: i + 1, part: 1, at: 1000 + i * 40_000, ms: 40_000, mime: "audio/webm", cut: "pause", staged: stagePart(Buffer.from("aa")) }, () => "writing", NOW.getTime(), () => null));
  finishRecording(id, () => "writing", NOW.getTime());
  texts.forEach((text, i) => saveSegmentText(id, i + 1, 2, { state: text ? "done" : "failed", tries: 1, text, usd: 0 }));
}
function host(fts = true) {
  const log: string[] = [];
  const h = startNotes({ log: (l) => log.push(l), tasks: null, index: openNotesIndex({ path: join(home(), "t.db"), fts }), everyMs: 3_600_000 });
  dispose = h.dispose;
  const list = async (a: NotesListArgs) => (await (h.handlers as Record<string, (a: unknown, c: unknown) => unknown>)["notes.list"]!(a, {})) as NotesPage;
  return { list, log };
}

describe("searching what was said", () => {
  test.each([true, false])("a hit is a row like any other: total, facets and paging count it, and it says where it was said (fts %p)", async (fts) => {
    const said = note("Call", "nothing here\n", "_global", ["work"]);
    record(said, "We begin with the weather.", null, "The budget was agreed on Friday.");
    const typed = note("Budget plan");
    note("Other");
    const { list } = host(fts);
    const page = await list({ q: "budget", spoken: true });
    expect(page.total).toBe(2);
    expect(page.facets).toMatchObject({ kind: { recording: 1, voice: 0, text: 1 }, tags: [{ tag: "work", count: 1 }], projects: [{ project: "_global", count: 2 }] });
    const row = (id: string) => page.items.find((i) => i.id === id)!;
    expect(row(said).heard).toEqual({ in: "recording", n: 3, text: "The budget was agreed on Friday." });
    expect(row(typed)).not.toHaveProperty("heard");
    expect((await list({ q: "budget", spoken: true, kind: "recording" })).items.map((i) => i.id)).toEqual([said]);
    expect((await list({ q: "budget", spoken: true, tag: "home" })).total).toBe(0);
    expect((await list({ q: "budget", spoken: true, limit: 1 }))).toMatchObject({ total: 2, items: [{}] });
  });

  test("every word must be there, as the start of a word, whatever its case and accents; the part with most of them is the place", async () => {
    const id = note("Call");
    record(id, "The offer goes out.", "Café Budget talk, the offer too.", "end");
    const { list } = host();
    const n = async (q: string) => (await list({ q, spoken: true })).items[0]?.heard?.n;
    expect(await n("OFFER bud")).toBe(2);
    expect(await n("cafe")).toBe(2);
    expect(await n("out café")).toBe(1);
    expect(await n("udget")).toBeUndefined();
    expect(await n("offer missing")).toBeUndefined();
    expect(await n("...")).toBeUndefined();
  });

  test("a long line gives a short piece around the hit", async () => {
    const id = note("Call");
    record(id, `${"before ".repeat(80)}needle ${"after ".repeat(80)}`);
    const { heard } = (await host().list({ q: "needle", spoken: true })).items[0]!;
    expect(heard!.text).toContain("before needle after");
    expect(heard!.text).toStartWith("…");
    expect(heard!.text).toEndWith("…");
    expect(heard!.text.length).toBeLessThanOrEqual(HEARD_CHARS + 2);
  });

  test("a corrected line is searched as it reads now, at once", async () => {
    const id = note("Call");
    record(id, "Meet at the old barn.");
    const { list } = host();
    const total = async (q: string) => (await list({ q, spoken: true })).total;
    expect([await total("barn"), await total("bank")]).toEqual([1, 0]);
    fixSegment(id, 1, "Meet at the old bank.");
    expect([await total("barn"), await total("bank")]).toEqual([0, 1]);
    fixSegment(id, 1, null);
    expect([await total("barn"), await total("bank")]).toEqual([1, 0]);
  });

  test("the passages of a voice note are searched too, and one added later is found", async () => {
    const id = note("Idea", "typed\n", "-proj-a");
    addSpoken("-proj-a", id, "first thought", 1);
    const { list } = host();
    expect((await list({ q: "zebra", spoken: true })).total).toBe(0);
    addSpoken("-proj-a", id, "then a zebra", 2);
    expect((await list({ q: "zebra", spoken: true })).items[0]).toMatchObject({ id, kind: "voice", heard: { in: "voice", n: 2, text: "then a zebra" } });
  });

  test("without the server's flag the words change nothing, and nothing spoken is stored in the index", async () => {
    const id = note("Call");
    record(id, "SPOKENWORD here");
    const { list } = host();
    expect((await list({ q: "SPOKENWORD", spoken: true })).total).toBe(1);
    expect(await list({ q: "SPOKENWORD" })).toMatchObject({ items: [], total: 0, facets: { kind: { recording: 0 }, tags: [], projects: [] } });
    expect((await list({ spoken: true })).items[0]).not.toHaveProperty("heard");
    for (const f of readdirSync(home()).filter((x) => x.startsWith("t.db"))) expect(readFileSync(join(home(), f)).includes("SPOKENWORD")).toBe(false);
  });

  test("one broken file hides only itself", async () => {
    const [bad, good] = [note("Bad"), note("Good")];
    record(bad, "same words");
    record(good, "same words");
    writeFileSync(join(recordingsRoot(), bad, "rec.json"), "{broken");
    const { list, log } = host();
    expect((await list({ q: "same words", spoken: true })).items.map((i) => i.id)).toEqual([good]);
    expect(log.join()).toContain(bad);
  });
});
