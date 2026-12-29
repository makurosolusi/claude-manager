import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NoteView, RethinkView, WayState } from "../src/rethink/rethink.types.ts";
import { CardPageSize } from "../src/web/components/pager.tsx";
import { ThoughtAgain } from "../src/web/components/requests.rethink.tsx";
import { fmtTime } from "../src/web/lib/format.ts";

const AT = Date.UTC(2026, 11, 20, 12); // test-only

const note = (over: Partial<NoteView> = {}, states: WayState[] = ["trying", "open", "open"]): NoteView => ({
  id: 1, at: AT, rootCause: "The page is drawn by a window behind.",
  sources: [{ date: "2026-11-12", url: "https://webkit.org/blog/1", says: "a flag turns it off" }],
  ways: states.map((state, i) => ({ n: i + 1, name: `idea-${i + 1}`, chance: 60 - i * 10, cost: "cost-hidden", proof: "proof-hidden", unusual: false, state })),
  firstTrial: { way: 1, worksWhen: "works-hidden", stopWhen: "stop-hidden" }, ...over,
});

const html = (view: RethinkView, hidePaths = false, size?: number, ended = false) =>
  renderToStaticMarkup(<CardPageSize value={size}><ThoughtAgain view={view} hidePaths={hidePaths} ended={ended} /></CardPageSize>);
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

afterEach(() => setCurrentLang("en"));

test("nothing without a note or a skip", () => {
  expect(html({ notes: [], skips: [] })).toBe("");
});

test("a note: time, root cause, ways in order with chance and state, sources; nothing internal", () => {
  const out = text(html({ notes: [note()], skips: [] }));
  const at = ["Thought again", fmtTime(AT), "Root cause:", "drawn by a window", "idea-1", "chance 60% · being tried", "idea-2", "chance 50% · not tried", "idea-3", "Sources (1)"].map((w) => out.indexOf(w));
  expect(at.every((i) => i >= 0)).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(out).not.toMatch(/rethink|\bnote\b|way 1|hidden|links were not checked/i);
});

test("a failed way keeps its lesson under it while the next one is tried", () => {
  const n = note({}, ["failed", "trying", "worked"]);
  n.ways[0]!.learned = "it stayed white";
  const markup = html({ notes: [n], skips: [] });
  expect(text(markup)).toMatch(/idea-1 chance 60% · did not work it stayed white .*idea-2 chance 50% · being tried .*idea-3 chance 40% · worked/);
  expect(markup.match(/<button/g)).toHaveLength(1); // the sources only
});

test("notes and skips together, newest first, the older ones behind the pager", () => {
  const view: RethinkView = {
    notes: [note({ id: 2, at: AT + 3000, rootCause: "newest cause" }), note({ id: 1, at: AT, rootCause: "oldest cause" })],
    skips: [{ at: AT + 1000, why: "these are separate wishes" }],
  };
  const all = text(html(view));
  expect(all.indexOf("newest cause")).toBeLessThan(all.indexOf("these are separate wishes"));
  expect(all.indexOf("these are separate wishes")).toBeLessThan(all.indexOf("oldest cause"));
  const paged = text(html(view, false, 1));
  expect(paged).toContain("newest cause");
  expect(paged).not.toContain("oldest cause");
  expect(paged).toContain("of 3");
});

test("only a skip: the heading and the reason", () => {
  const out = text(html({ notes: [], skips: [{ at: AT, why: "these are separate wishes" }] }));
  expect(out).toContain("Thought again");
  expect(out).toContain("Not a loop: these are separate wishes");
});

test("very long text is allowed to wrap", () => {
  const long = "/x".repeat(100);
  const n = note({ rootCause: "word ".repeat(120) });
  n.ways[0]!.name = long;
  const markup = html({ notes: [n], skips: [] });
  expect(markup).toContain('<li class="flex min-w-0 flex-col gap-1.5 text-sm break-words">');
  expect(markup).toContain(`<div class="min-w-0 flex-1 break-words"><p>${long}`);
});

test("only an http(s) address is a link", () => {
  const sources = ["https://ok.example/a", "javascript:alert(1)", "data:text/html,x", "not an address"].map((url) => ({ date: "2020-03-01", url, says: "says" }));
  const markup = html({ notes: [note({ sources })], skips: [] });
  expect(text(markup)).toContain("Mar 1, 2020");
  expect(markup).not.toContain("2020-03-01");
  expect([...markup.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(["https://ok.example/a"]);
  expect(text(markup)).toContain("Sources (4)");
  expect(text(markup)).toContain("javascript:alert(1)");
});

test("only an unusual way carries the badge, between its name and its chance", () => {
  const n = note();
  n.ways[1]!.unusual = true;
  const view = { notes: [n], skips: [] };
  expect(html(view).match(/data-slot="badge"/g)).toHaveLength(1);
  expect(text(html(view))).toMatch(/idea-2 Unusual way chance 50%/);
  setCurrentLang("id");
  expect(text(html(view))).toMatch(/idea-2 Cara tak biasa peluang 50%/);
});

test("a source says when it was published, always with the year; other text stands alone", () => {
  const year = new Date().getFullYear();
  const sources = [
    { date: `${year}-11-12`, url: "https://ok.example/a", says: "linked" },
    { date: `${year}-11-12`, url: "no address", says: "plain" },
    { date: "catatan lama", url: "old note", says: "undated" },
  ];
  const view = { notes: [note({ sources })], skips: [] };
  const out = text(html(view));
  expect(out.split(`Published Nov 12, ${year}`)).toHaveLength(3);
  expect(out).toContain("old note · catatan lama");
  setCurrentLang("id");
  expect(text(html(view)).split(`Terbit 12 Nov ${year}`)).toHaveLength(3);
});

const NEXT = "Next: the manager tries another of these ways itself.";
const NEW = "Next: the manager looks for new ways itself before anything is changed again.";

test.each([
  [["failed", "open", "open"], NEXT],
  [["failed", "failed", "open"], NEW],
] as [WayState[], string][])("ways %p say what comes next, once, between the ways and the sources", (states, line) => {
  const out = text(html({ notes: [note({}, states)], skips: [{ at: AT - 1, why: "older skip" }] }));
  expect(out.split("Next:")).toHaveLength(2);
  expect(out.indexOf(line)).toBeGreaterThan(out.indexOf("idea-3"));
  expect(out.indexOf(line)).toBeLessThan(out.indexOf("Sources (1)"));
});

test("no next line while a way is tried or worked, after a newer skip, for an older note, or once the request ended", () => {
  const spent = note({}, ["failed", "failed", "open"]);
  const none: RethinkView[] = [
    { notes: [note({}, ["failed", "trying", "open"])], skips: [] },
    { notes: [note({}, ["failed", "worked", "open"])], skips: [] },
    { notes: [spent], skips: [{ at: AT + 1, why: "separate" }] },
    { notes: [note({ id: 2, at: AT + 1 }), spent], skips: [] },
  ];
  for (const view of none) expect(text(html(view))).not.toContain("Next:");
  expect(text(html({ notes: [spent], skips: [] }, false, undefined, true))).not.toContain("Next:");
});

test("the next line in Indonesian", () => {
  setCurrentLang("id");
  const out = (states: WayState[]) => text(html({ notes: [note({}, states)], skips: [] }));
  expect(out(["failed", "open"])).toContain("Berikutnya: manager sendiri yang mencoba cara lain dari list ini.");
  expect(out(["failed", "failed"])).toContain("Berikutnya: manager sendiri yang mencari cara baru, sebelum ada yang diubah lagi.");
});

test("hide paths masks the manager's text", () => {
  const path = "/Users/someone/secret/place.ts";
  const n = note({ rootCause: `cause in ${path}`, sources: [{ date: "2026-11-12", url: "https://ok.example/a", says: `see ${path}` }] }, ["failed"]);
  n.ways[0]!.name = `change ${path}`;
  n.ways[0]!.learned = `broke ${path}`;
  const view = { notes: [n], skips: [{ at: AT, why: `skip ${path}` }] };
  expect(html(view)).toContain(path);
  expect(html(view, true)).not.toContain("/Users/someone");
});

test("unchecked links are said, and Indonesian words", () => {
  setCurrentLang("id");
  const out = text(html({ notes: [note({ linksUnchecked: true })], skips: [{ at: AT, why: "lain hal" }] }));
  for (const w of ["Dipikir ulang", "Akar masalah:", "peluang 60% · sedang dicoba", "belum dicoba", "Sumber (1)", "Link-nya belum diperiksa: saat itu tidak ada jaringan.", "Bukan berputar-putar:"]) expect(out).toContain(w);
});
