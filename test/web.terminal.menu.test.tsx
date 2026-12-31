import { afterEach, describe, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { layoutHints, MENU_SAY, splitItems, terminalMenuItems,type Arrange, type Say } from "../src/web/components/terminal.menu.tsx";
import { MORE_SHORTCUTS } from "../src/web/lib/shortcuts.list.ts";

afterEach(() => setCurrentLang("en"));

const make = (selection: string, chat: string | null, written: string[] = []) => {
  const calls: string[] = [];
  const term = { getSelection: () => selection, selectAll: () => calls.push("all"), clear: () => calls.push("clear"), paste: (t: string) => calls.push(`paste:${t}`), focus: () => calls.push("focus") };
  const said: Say[] = [];
  const items = terminalMenuItems({ term, chat, say: (s) => said.push(s), rename: () => calls.push("rename"), clipboard: { writeText: async (t) => void written.push(t), readText: async () => "pasted" } });
  return { items, calls, said, byId: (id: string) => items.find((i) => i.id === id)! };
};

describe("terminal context menu", () => {
  test("entries in the asked order, separators before Ask manager and Rename", () => {
    const { items } = make("x", "m1");
    expect(items.map((i) => i.label)).toEqual(["Copy", "Paste", "Select all", "Clear", "Ask manager", "Mention to manager", "Rename terminal…"]);
    expect(items.filter((i) => i.separated).map((i) => i.id)).toEqual(["ask", "rename"]);
  });
  test("with nothing selected the selection entries are disabled, the rest are not", () => {
    const { byId } = make("", "m1");
    for (const id of ["copy", "ask", "mention"]) expect(byId(id).disabled).toBe("Select text in the terminal first");
    for (const id of ["paste", "all", "clear", "rename"]) expect(byId(id).disabled).toBeUndefined();
  });
  test("manager entries need an open chat", () => {
    const { byId } = make("text", null);
    expect(byId("ask").disabled).toBe(MENU_SAY().noChat);
    expect(byId("mention").disabled).toBe(MENU_SAY().noChat);
    expect(byId("copy").disabled).toBeUndefined();
  });
  test("copy writes the selection and says Copied", async () => {
    const written: string[] = [];
    const { byId, said } = make("hello", "m1", written);
    byId("copy").onSelect();
    await Promise.resolve();
    await Promise.resolve();
    expect(written).toEqual(["hello"]);
    expect(said).toEqual([{ tone: "success", text: "Copied" }]);
  });
  test("paste sends the clipboard to the terminal; select all, clear and rename act", async () => {
    const { byId, calls } = make("", null);
    byId("paste").onSelect();
    await Promise.resolve();
    await Promise.resolve();
    byId("all").onSelect();
    byId("clear").onSelect();
    byId("rename").onSelect();
    expect(calls).toEqual(["paste:pasted", "focus", "all", "clear", "rename"]);
  });
});

describe("arranging from the menu", () => {
  const did: string[] = [];
  const arrange = (over: Partial<Arrange> = {}): Arrange => ({ mac: true, room: () => true, split: (s) => did.push(`split ${s}`), moves: [], move: (s) => did.push(`move ${s}`), ...over });
  const entries = (a: Arrange, tab = false) => terminalMenuItems({ term: null, chat: null, say: () => {}, rename: () => {}, tab, arrange: a, clipboard: undefined as never });

  test("one terminal offers the two splits; moves and join come with what they can change", () => {
    expect(entries(arrange(), true).map((i) => i.id)).toEqual(["rename", "split-right", "split-down"]);
    const all = entries(arrange({ moves: [{ side: "left", room: true }, { side: "down", room: false }], join: () => did.push("join") }));
    expect(all.slice(-5).map((i) => [i.label, i.disabled])).toEqual([["Split right", undefined], ["Split down", undefined], ["Move left", undefined], ["Move down", "Not enough room"], ["Join panes", undefined]]);
    for (const id of ["split-right", "split-down", "move-left", "join"]) all.find((i) => i.id === id)!.onSelect();
    expect(did).toEqual(["split right", "split down", "move left", "join"]);
  });

  test("in a narrow part only the side without room is off, and says why; Indonesian words", () => {
    setCurrentLang("id");
    const items = entries(arrange({ room: (s) => s === "down" }));
    expect(items.slice(-2).map((i) => [i.label, i.disabled])).toEqual([["Bagi ke kanan", "Ruangnya tidak cukup"], ["Bagi ke bawah", undefined]]);
  });

  test("the split button's entries are the menu's own two, without a separator; its name in both languages", () => {
    const a = arrange({ moves: [{ side: "left", room: true }], join: () => {} });
    const two = splitItems(a);
    expect(two.map((i) => [i.id, i.separated])).toEqual([["split-right", undefined], ["split-down", undefined]]);
    expect(entries(a, true).slice(1, 3).map((i) => [i.label, i.hint, i.separated])).toEqual([[two[0]!.label, two[0]!.hint, true], [two[1]!.label, two[1]!.hint, undefined]]);
    expect(MENU_SAY().split).toBe("Split terminal");
    setCurrentLang("id");
    expect(MENU_SAY().split).toBe("Bagi terminal");
  });

  test("a window of its own comes right after Rename; while the terminal is in it, both ways back to it are there", () => {
    const window = (away: boolean, canShow = true) => ({ away, canShow, open: () => did.push("open"), show: () => did.push("show"), back: () => did.push("back") });
    const here = entries(arrange({ window: window(false) }), true);
    expect(here.map((i) => i.id)).toEqual(["rename", "window", "split-right", "split-down"]);
    expect([here[1]!.label, here[1]!.hint, here[2]!.separated]).toEqual(["Move to a new window", "⌥⇧O", true]);
    setCurrentLang("id");
    const there = entries(arrange({ window: window(true) }), true);
    expect(there.slice(1, 3).map((i) => i.label)).toEqual(["Tampilkan jendelanya", "Kembalikan ke sini"]);
    did.length = 0;
    for (const i of [here[1]!, there[1]!, there[2]!]) i.onSelect();
    expect(did).toEqual(["open", "show", "back"]);
    const elsewhere = entries(arrange({ window: window(true, false) }), true);
    expect(elsewhere.map((i) => i.id)).toEqual(["rename", "window-back", "split-right", "split-down"]);
    expect([elsewhere[1]!.label, elsewhere[1]!.hint]).toEqual(["Kembalikan ke sini", "⌥⇧O"]);
  });

  test("the keys beside the entries are the keys that work", () => {
    for (const mac of [true, false]) {
      const hint = layoutHints(mac);
      for (const [label, words] of [["Split right", hint.splitRight], ["Split down", hint.splitDown], ["Join panes", hint.join], ["Move to a new window", hint.window], ["Move it", hint.left.slice(0, -2)]] as const) {
        const row = MORE_SHORTCUTS.find((s) => s.what.toLowerCase().includes(label.toLowerCase()))!;
        const press = row.press(mac);
        const keys = [press.metaKey && "⌘", press.ctrlKey && "Ctrl", press.altKey && (mac ? "⌥" : "Alt"), press.shiftKey && (mac ? "⇧" : "Shift")].filter(Boolean);
        for (const k of keys) expect(words).toContain(k as string);
        expect(words.endsWith((press.code ?? press.key).replace("Key", "").toUpperCase())).toBe(true);
        expect(row.heard?.({ ...press, key: press.key || press.code!.slice(3).toLowerCase() } as never, mac)).toBe(true);
      }
    }
  });
});
