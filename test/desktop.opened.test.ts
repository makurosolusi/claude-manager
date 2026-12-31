import { expect, test } from "bun:test";
import { createOpened, isBlank, type Now, type Opened, opener, plan, siteAhead, siteOf, staysInTab, writes } from "../src/desktop/desktop.opened.ts";
import type { Step, StepAct } from "../src/desktop/desktop.types.ts";

const entry = (over: Partial<Opened> = {}): Opened => ({ agent: "agent-a", kind: "window", pid: 10, bundleId: "com.apple.TextEdit", app: "TextEdit", windowId: 5, title: "Untitled", wrote: false, his: false, start: false, told: false, made: true, sure: true, young: false, empty: false, ...over });
const now = (over: Partial<Now> = {}): Now => ({ frontId: 1, titles: [{ id: 5, title: "Untitled" }], protectedApp: false, ...over });

test("blank pages and empty documents", () => {
  for (const title of ["Untitled 22 — Edited", "Untitled", "Tab Baru", "Start Page", "New Tab", "Favorites", "Tanpa Judul 2", "Halaman Awal"]) expect(isBlank(title)).toBe(true);
  for (const title of ["Untitled letter", "", "Surat — Edited"]) expect(isBlank(title)).toBe(false);
});

test("the site name of a bare address only", () => {
  expect(siteOf("https://www.youtube.com/")).toBe("youtube");
  expect(siteOf("youtube.com")).toBe("youtube");
  expect(siteOf("bbc.co.uk")).toBe("bbc");
  for (const text of ["youtube.com/watch?v=1", "youtube.com?q=1", "cari resep", "mail.google.com", "youtube", ""]) expect(siteOf(text)).toBeNull();
});

test("which steps open a tab or a window", () => {
  const key = (keys: string) => opener({ verb: "key", keys });
  const menu = (...path: string[]) => opener({ verb: "choose", path });
  expect(key("cmd+t")).toBe("tab");
  expect(key("cmd+n")).toBe("window");
  expect(menu("File", "New")).toBe("window");
  expect(menu("File", "New Window")).toBe("window");
  expect(menu("File", "New Tab")).toBe("tab");
  for (const keys of ["cmd+w", "cmd+shift+t", "cmd+shift+n", "t", "nonsense+"]) expect(key(keys)).toBeNull();
  expect(menu("File", "New Folder")).toBeNull();
  expect(menu()).toBeNull();
  expect(opener({ verb: "type", text: "cmd+t" })).toBeNull();
});

test("which steps stay in the tab, which write, and the site the next two go to", () => {
  const act = (a: StepAct, over: object = {}) => ({ line: 1, text: "", do: "act", act: a, ...over }) as Step;
  const key = (keys: string) => act({ verb: "key", keys });
  const text = act({ verb: "type", text: "youtube.com" });
  expect([text, key("enter"), key("cmd+l")].map(staysInTab)).toEqual([true, true, true]);
  expect([key("ctrl+tab"), key("cmd+1"), act({ verb: "click", at: { name: "News" } })].map(staysInTab)).toEqual([false, false, false]);
  expect([text, key("cmd+v"), key("shift+a")].map(writes)).toEqual([true, true, true]);
  expect([key("cmd+a"), key("enter"), key("ctrl+a")].map(writes)).toEqual([false, false, false]);
  expect(siteAhead([text, key("enter")])).toBe("youtube");
  const elsewhere = act({ verb: "type", text: "youtube.com" }, { place: { at: "window", title: "News" } });
  for (const steps of [[], [text], [text, key("tab")], [key("enter"), text], [elsewhere, key("enter")]]) expect(siteAhead(steps)).toBeNull();
});

test("a changed title clears `wrote`;the same one, the unsaved mark and no title do not", () => {
  const opened = createOpened();
  opened.add(entry());
  const only = () => opened.of("agent-a")[0]!;
  opened.wrote(5);
  for (const same of ["Untitled", "Untitled — Edited", ""]) opened.titled(5, same);
  expect(only().wrote).toBe(true);
  opened.titled(5, "Surat.rtf");
  expect(only()).toMatchObject({ wrote: false, title: "Surat.rtf" });
  opened.wrote(5);
  opened.titled(5, "Surat.rtf");
  expect(only().wrote).toBe(true);
});

test("a title names the newest tab of its window", () => {
  const opened = createOpened();
  opened.add(entry({ kind: "tab", title: "Docs" }));
  opened.add(entry({ kind: "tab", title: "Start Page" }));
  opened.titled(5, "YouTube");
  expect(opened.of("agent-a").map((e) => e.title)).toEqual(["Docs", "YouTube"]);
});

test("a window that came to the front without a step, or under the owner's hand, is his", () => {
  const opened = createOpened();
  const his = () => opened.of("agent-a").map((e) => e.his);
  opened.add(entry({ windowId: 5 }));
  opened.sample(5, false);
  opened.sample(null, false);
  opened.sample(5, false);
  expect(his()).toEqual([false]);
  opened.sample(1, false);
  opened.titled(5, "Untitled");
  opened.sample(5, false);
  expect(his()).toEqual([false]);
  opened.sample(1, false);
  opened.sample(5, false);
  expect(his()).toEqual([true]);
  opened.add(entry({ windowId: 6 }));
  opened.sample(6, true);
  expect(his()).toEqual([true, true]);
});

test("one window is listed once per agent, every tab on its own; agents see their own", () => {
  const opened = createOpened();
  opened.add(entry());
  opened.wrote(5);
  opened.add(entry());
  expect(opened.of("agent-a")).toHaveLength(1);
  expect(opened.of("agent-a")[0]!.wrote).toBe(true);
  opened.add(entry({ agent: "agent-b" }));
  opened.add(entry({ kind: "tab" }));
  opened.add(entry({ kind: "tab" }));
  expect([opened.of("agent-a").length, opened.of("agent-b").length, opened.of("agent-c").length, opened.size()]).toEqual([3, 1, 0, 4]);
  opened.drop(opened.of("agent-b")[0]!);
  opened.drop(entry());
  expect([opened.of("agent-b").length, opened.size()]).toEqual([0, 3]);
});

test("what is kept", () => {
  const keep: [Partial<Opened>, Partial<Now>, boolean][] = [
    [{ his: true }, {}, true],
    [{}, { protectedApp: true }, true],
    [{}, { titles: [] }, true],
    [{ kind: "tab" }, { titles: [] }, true],
    [{ kind: "tab" }, { titles: [{ id: 1, title: "Untitled" }, { id: 2, title: "Untitled" }] }, true],
    [{ kind: "tab", title: "" }, { titles: [{ id: 1, title: "" }] }, true],
    [{}, { frontId: 5 }, false],
    [{ start: true }, { titles: [{ id: 5, title: "Report.docx" }] }, false],
    [{ wrote: true }, {}, false],
  ];
  for (const [over, at, close] of keep) expect(plan(entry(over), now(at), close)).toBe("keep");
});

test("what is closed", () => {
  expect(plan(entry(), now(), false)).toBe("close");
  expect(plan(entry(), now({ titles: [{ id: 5, title: "Untitled" }, { id: 6, title: "Untitled" }] }), false)).toBe("close");
  expect(plan(entry(), now({ frontId: 5 }), true)).toBe("close");
  expect(plan(entry({ start: true }), now(), false)).toBe("close");
  expect(plan(entry({ kind: "tab", title: "YouTube" }), now({ titles: [{ id: 9, title: "YouTube" }] }), false)).toBe("close");
});

test("text is dropped only with every proof; without one the window is closed in the ordinary way", () => {
  expect(plan(entry({ wrote: true }), now({ frontId: 5 }), true)).toBe("discard");
  for (const over of [{ made: false }, { sure: false }, { start: true, made: false, empty: false }]) expect(plan(entry({ wrote: true, ...over }), now(), true)).toBe("close");
  expect(plan(entry({ wrote: true, start: true, made: false, empty: true }), now(), true)).toBe("discard");
  expect(plan(entry({ kind: "tab", wrote: true }), now(), true)).toBe("close");
  expect(plan(entry({ wrote: true, his: true }), now(), true)).toBe("keep");
});

test("in the window a program started with, `empty` is the proof, and it goes with `wrote` when the title changes", () => {
  const first = { start: true, made: false, wrote: true, empty: true };
  expect(plan(entry(first), now({ frontId: 5 }), true)).toBe("discard");
  expect(plan(entry(first), now(), false)).toBe("keep");
  for (const over of [{ empty: false }, { start: true, made: false, empty: false }, { sure: false }])expect(plan(entry({ ...first, ...over }), now(), true)).toBe("close");
  expect(plan(entry({ ...first, his: true }), now(), true)).toBe("keep");
  expect(plan(entry({ made: false, wrote: true, empty: true }), now(), true)).toBe("discard"); // no window of the start, seen to be empty
  const opened = createOpened();
  opened.add(entry(first));
  opened.titled(5, "Untitled — Edited");
  expect(opened.all()[0]!.empty).toBe(true);
  opened.titled(5, "Untitled 2");
  expect(opened.all()[0]).toMatchObject({ wrote: false, empty: false });
});

test("one window too many takes `made` from what was opened in a program just started, and only there", () => {
  const opened = createOpened();
  opened.add(entry({ windowId: 5, young: true }));
  opened.add(entry({ windowId: 6 }));
  opened.add(entry({ windowId: 7, pid: 20, young: true }));
  opened.extra(10);
  expect(opened.all().map((e) => e.made)).toEqual([false, true, true]);
});

test("a time without watching, or another agent's work, takes the proof away", () => {
  const opened = createOpened();
  const facts = () => opened.of("agent-a").map(({ his, sure }) => [his, sure]);
  for (const [windowId, pid] of [[5, 10], [6, 10], [7, 20]] as const) opened.add(entry({ windowId, pid }));
  opened.others("agent-a", 5, 10);
  opened.others("agent-b", 9, 10);
  expect(facts()).toEqual([[false, true], [false, true], [false, true]]);
  opened.others("agent-b", 5, 10);
  opened.others("agent-b", null, 10);
  expect(facts()).toEqual([[true, false], [false, false], [false, true]]);
  opened.unwatched();
  expect(facts()[2]).toEqual([false, false]);
});
