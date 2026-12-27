import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { WhatsnewItem } from "../src/web/components/whatsnew.item.tsx";
import { GroupLines, WhatsnewRelease } from "../src/web/components/whatsnew.release.tsx";
import { markOnOpen, resetWhatsnew, whatsnewState, WHATSNEW_IO, type Visit } from "../src/web/lib/whatsnew.client.ts";
import { headline, visitVerdict } from "../src/web/lib/whatsnew.filter.ts";
import { WhatsnewBody } from "../src/web/pages/whatsnew.page.tsx";
import { parseItem } from "../src/whatsnew/whatsnew.parse.ts";
import type { NoteItem, Release, WhatsnewSeen, WhatsnewView } from "../src/whatsnew/whatsnew.types.ts";

// test-only fixtures
const item = (id: string, over: Partial<NoteItem> = {}): NoteItem => ({ id, category: "improved", title: `Title ${id}`, body: "", highlight: false, links: [], ...over });
const SEEN: WhatsnewSeen = { version: "3.0.0", unreleasedIds: [], toastFor: null, marked: true };
const MANY = Array.from({ length: 18 }, (_, i) => item(`m${i}`));
const NEW: Release = { version: "3.1.0", date: "2026-12-20", items: MANY };
const OLD: Release = { version: "3.0.0", date: "2026-12-01", items: [item("o1", { title: "Old highlight", highlight: true }), item("o2")] };
const view = (over: Partial<WhatsnewView> = {}): WhatsnewView =>
  ({ version: "3.1.0", builtAt: "2026-12-20T00:00:00.000Z", releases: [NEW, OLD], total: 2, unread: 18, seen: SEEN, ...over });
const noop = () => {};
const body = (v: WhatsnewView, visit?: Visit, q = "") => renderToStaticMarkup(
  <WhatsnewBody view={v} visit={visit} older={[]} q={q} cats={new Set()} onQuery={noop} onToggle={noop} onMarkAll={noop} onOlder={noop} onCloseError={noop} />,
);
const realIo = { ...WHATSNEW_IO };
afterEach(() => { Object.assign(WHATSNEW_IO, realIo); resetWhatsnew(); setCurrentLang("en"); });

describe("header sentence", () => {
  const first: WhatsnewSeen = { version: "3.0.0", unreleasedIds: [], toastFor: null };
  const say = (seen: WhatsnewSeen, unread: number, newest = true) => visitVerdict("3.1.0", newest, { seen, unread });

  test("English: new since the visit, nothing new, first visit, newest unknown", () => {
    expect(say(SEEN, 23)).toEqual({ level: "good", title: "You have 3.1.0, the newest", line: "23 changes since your last visit" });
    expect(say(SEEN, 1).line).toBe("1 change since your last visit");
    expect(say(SEEN, 0).line).toBe("nothing new since your last visit");
    expect(say(first, 4).line).toBe("first visit: 4 changes to look at");
    expect(say(first, 0).line).toBe("first visit");
    expect(say(SEEN, 0, false)).toMatchObject({ level: "unknown", title: "Installed version 3.1.0" });
  });

  test("Indonesian: the same branches", () => {
    setCurrentLang("id");
    expect(say(SEEN, 23)).toMatchObject({ title: "Anda memakai 3.1.0, yang terbaru", line: "23 perubahan sejak kunjungan terakhir Anda" });
    expect(say(SEEN, 0).line).toBe("tidak ada yang baru sejak kunjungan terakhir Anda");
    expect(say(first, 4).line).toBe("kunjungan pertama: 4 perubahan untuk dilihat");
    expect(say(first, 0, false)).toMatchObject({ title: "Versi terpasang 3.1.0", line: "kunjungan pertama" });
  });
});

describe("seen on open", () => {
  test("opening marks once something is unread; the visit's New marks and count stay", async () => {
    const puts: unknown[] = [];
    WHATSNEW_IO.put = async (b) => (puts.push(b), view({ unread: 0, seen: { ...SEEN, version: "3.1.0" } }));
    const visit: Visit = { seen: SEEN, unread: 18 };
    await markOnOpen(visit);
    expect(puts).toEqual([{ all: true }]);
    const after = whatsnewState().view!;
    expect(after.unread).toBe(0);
    const html = body(after, visit);
    expect(html).toContain("18 changes since your last visit");
    expect(html.match(/data-new/g)!.length).toBeGreaterThan(5); // the release row and its shown lines
    expect(html).not.toContain("Mark all as seen");
  });

  test("nothing unread after an earlier visit writes nothing; a first visit does", async () => {
    let puts = 0;
    WHATSNEW_IO.put = async () => (puts++, view({ unread: 0 }));
    await markOnOpen({ seen: SEEN, unread: 0 });
    expect(puts).toBe(0);
    await markOnOpen({ seen: { version: "3.1.0", unreleasedIds: [], toastFor: null }, unread: 0 });
    expect(puts).toBe(1);
  });

  test("a refused mark (read-only) throws nothing and leaves the button", async () => {
    WHATSNEW_IO.put = async () => { throw new Error("403"); };
    await markOnOpen({ seen: SEEN, unread: 18 });
    expect(whatsnewState().error).toBeUndefined();
    expect(body(view())).toContain("Mark all as seen");
  });
});

describe("folding", () => {
  test("a group shows five lines and a button naming the total; opened it shows all", () => {
    const lines = (all: boolean) => renderToStaticMarkup(<GroupLines items={MANY} all={all} onToggle={noop} isFresh={() => false} />);
    expect(lines(false).match(/data-item=/g)).toHaveLength(5);
    expect(lines(false)).toMatch(/aria-expanded="false"[^>]*>Show all 18<\/button>/);
    expect(lines(true).match(/data-item=/g)).toHaveLength(18);
    expect(lines(true)).toMatch(/aria-expanded="true"[^>]*>Show fewer<\/button>/);
    expect(renderToStaticMarkup(<GroupLines items={MANY.slice(0, 5)} all={false} onToggle={noop} isFresh={() => false} />)).not.toContain("Show all");
  });

  test("a folded release says its date, count and first highlight", () => {
    const html = renderToStaticMarkup(<WhatsnewRelease release={OLD} open={false} seen={SEEN} />);
    expect(html).toContain("2026-12-01");
    expect(html).toContain("2 changes");
    expect(html).toMatch(/<span data-first[^>]*>Old highlight<\/span>/);
    expect(html).not.toContain("data-new");
  });

  test("a category heading has its icon; one without a picture of its own gets a circle", () => {
    const release = { ...OLD, items: (["fixed", "breaking"] as const).map((category) => ({ ...OLD.items[0]!, id: category, category, highlight: false })) };
    const html = renderToStaticMarkup(<WhatsnewRelease release={release} open seen={SEEN} />);
    expect(html).toMatch(/<h3[^>]*><svg[^>]*lucide-wrench[^>]*>.*?<\/svg>Fixed<\/h3>/);
    expect(html).toMatch(/<h3[^>]*><svg[^>]*lucide-circle [^>]*>.*?<\/svg>Breaking<\/h3>/);
  });

  test("search shows every match, past the fold", () => {
    expect(body(view(), undefined, "Title m").match(/data-item=/g)).toHaveLength(18);
  });
});

describe("badges, links and titles", () => {
  test("no category badge under a heading; each search result has one", () => {
    const chips = (html: string) => (html.match(/>Improved<\/span>/g) ?? []).length;
    expect(chips(body(view()))).toBe(0);
    expect(chips(body(view(), undefined, "Title m"))).toBe(18);
  });

  test("a link after the sentence is shown inside it, and Try it does not repeat it", () => {
    const parsed = parseItem("Central opens on Today. [Open Central](#/central)", "improved")!;
    const html = renderToStaticMarkup(<WhatsnewItem item={parsed} />);
    expect(html).toMatch(/Central opens on Today\.<span> <a href="#\/central"/);
    const pinned = renderToStaticMarkup(<WhatsnewItem item={parsed} pinned />);
    expect(pinned.match(/href="#\/central"/g)).toHaveLength(1);
  });

  test("a cut title is not repeated: the first sentence is the title, the rest its line", () => {
    const long = "The long list of what changed now opens short and calm with only the newest release unfolded for you.";
    const parsed = parseItem(`**${long}** Older ones fold.`, "improved")!;
    expect(parsed.title).toEndWith("…");
    expect(headline(parsed)).toEqual({ title: `**${long}**`, rest: "Older ones fold.", full: true });
    const html = renderToStaticMarkup(<WhatsnewItem item={parsed} />);
    expect(html).not.toContain("…");
    expect(html.split("The long list")).toHaveLength(2);
    expect(headline(item("a"))).toEqual({ title: "Title a", rest: "", full: false });
  });
});
