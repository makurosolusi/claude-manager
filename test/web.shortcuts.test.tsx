import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ShortcutsList } from "../src/web/components/shortcuts.list.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { PAGE_WORDS, SETTING_WORDS } from "../src/web/lib/palette.words.ts";
import { SECTIONS } from "../src/web/lib/settings.registry.ts";
import { NAV_PAGES, OFF_NAV_PAGES, SETTINGS_NAV } from "../src/web/lib/shell.routes.ts";
import { keysOf, MORE_SHORTCUTS, TOP_SHORTCUTS, topShortcuts } from "../src/web/lib/shortcuts.list.ts";
import { keyLabel, setOverrides, setRecording } from "../src/web/lib/shortcuts.keys.ts";
import { isHelpKey, isNewChatKey } from "../src/web/lib/shortcuts.ts";
import { onPageSpeechKey } from "../src/web/lib/voice.browser.ts";
import { addSpeechPlayer, resetSpeechStop } from "../src/web/lib/voice.stop.ts";

const noop = () => undefined;
const ALL = [...TOP_SHORTCUTS, ...MORE_SHORTCUTS];

describe("F21: one sheet with the shortcuts", () => {
  test("every line is a press its own rule answers to, on a Mac and elsewhere, and no two share keys", () => {
    for (const mac of [true, false]) {
      expect(ALL.filter((s) => !s.heard(s.press(mac), mac)).map((s) => s.what)).toEqual([]);
      const keys = ALL.map((s) => keysOf(s, mac).join("+"));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
  test("the keys read as the buttons write them", () => {
    const of = (what: string, mac: boolean) => keysOf(ALL.find((s) => s.what === what)!, mac);
    expect(of("Notes", true).join("")).toBe(keyLabel("notes", true));
    expect(of("Notes", false).join("+")).toBe(keyLabel("notes", false));
    expect(of("Schedule", false).join("+")).toBe(keyLabel("jobs", false));
    expect([of("New chat", true), of("New chat", false), of("This list", true)]).toEqual([["⌘", "⇧", "O"], ["Ctrl", "Shift", "O"], ["?"]]);
  });
  test("Cmd+N is New chat in an app window only: in a tab it stays the browser's", () => {
    const press = (key: string, shiftKey = false, over = {}) => ({ key, metaKey: true, ctrlKey: false, altKey: false, shiftKey, ...over });
    expect([isNewChatKey(press("n"), true), isNewChatKey(press("n", false, { metaKey: false, ctrlKey: true }), true), isNewChatKey(press("o", true), true)]).toEqual([true, true, true]);
    expect([isNewChatKey(press("n")), isNewChatKey(press("n"), false), isNewChatKey(press("n", true), true)]).toEqual([false, false, false]);
    expect(isNewChatKey(press("o", true))).toBe(true);
    for (const mac of [true, false]) expect(topShortcuts(true).every((s) => s.heard(s.press(mac), mac))).toBe(true);
    const sheet = (app: boolean) => renderToStaticMarkup(<ShortcutsList mac all={false} app={app} onAll={noop} />).match(/New chat<\/dt>.*?<\/dd>/)![0].match(/>([^<]+)<\/kbd>/g)!.join("");
    expect([sheet(true), sheet(false)]).toEqual([">⌘</kbd>>N</kbd>", ">⌘</kbd>>⇧</kbd>>O</kbd>"]);
  });
  test("fifteen first, the voice keys on top, all behind one button", () => {
    const html = renderToStaticMarkup(<ShortcutsList mac all={false} onAll={noop} />);
    expect(html.match(/<dt/g)).toHaveLength(15);
    expect(TOP_SHORTCUTS.slice(0, 5).map((s) => [s.what, keysOf(s, true).join("")])).toEqual([["Dictate (tap, or hold while you talk)", "⌥V"], ["Start or pause a conversation", "⌥⇧V"], ["End the conversation", "⌥⇧E"],["Voice replies on or off", "⌥⇧S"], ["Call the manager", "⌥⇧H"]]);
    expect(html).toContain("Show all shortcuts");
    expect(renderToStaticMarkup(<ShortcutsList mac all onAll={noop} />).match(/<dt/g)).toHaveLength(ALL.length);
  });
  test("the button behind the first ones speaks the page's language", () => {
    setCurrentLang("id");
    try {
      expect(renderToStaticMarkup(<ShortcutsList mac all={false} onAll={noop} />)).toContain(">Tampilkan semua shortcut</button>");
    } finally { setCurrentLang("en"); }
  });
  test("a key of his own shows on the sheet in place of the default", () => {
    setOverrides(["notes=Alt+Shift+KeyX"]);
    try {
      expect(renderToStaticMarkup(<ShortcutsList mac all={false} onAll={noop} />).match(/Notes<\/dt>.*?<\/dd>/)![0].match(/>([^<]+)<\/kbd>/g)!.join("")).toBe(">⌥</kbd>>⇧</kbd>>X</kbd>");
    } finally { setOverrides([]); }
  });
  test("? opens it, but never while typing, under a dialog or with another key held", () => {
    const e = { key: "?", metaKey: false, ctrlKey: false, altKey: false };
    const field = { closest: () => ({}) }, page = { closest: () => null };
    expect(isHelpKey(e, page, false)).toBe(true);
    expect([isHelpKey(e, field, false), isHelpKey(e, page, true), isHelpKey({ ...e, metaKey: true }, page, false), isHelpKey({ ...e, isComposing: true }, page, false), isHelpKey({ ...e, key: "/" }, page, false)]).toEqual([false, false, false, false, false]);
  });
});

test("while a new key is typed in, Esc leaves the spoken reply alone", () => {
  resetSpeechStop();
  let stopped = 0;
  const remove = addSpeechPlayer({ active: () => true, paused: () => false, who: () => "m1", pause: noop, resume: noop, stop: () => void stopped++ } as never);
  const esc = () => onPageSpeechKey({ key: "Escape", target: null, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, preventDefault: noop, stopPropagation: noop } as unknown as KeyboardEvent);
  try {
    setRecording(true);
    esc();
    expect(stopped).toBe(0);
    setRecording(false);
    esc();
    expect(stopped).toBeGreaterThan(0);
  } finally { setRecording(false); remove(); resetSpeechStop(); }
});

describe("F22: the quick search knows Indonesian", () => {
  const found = (q: string) => mergeItems(q, [], []).map((i) => `${i.group}:${i.label}`);
  test("each word finds its page or setting", () => {
    const want: [string, string][] = [["catatan", "Pages:Notes"], ["pengingat", "Pages:Reminders"], ["jadwal", "Pages:Scheduled jobs"], ["tugas", "Pages:Tasks"], ["pesan", "Pages:Inbox"], ["suara", "Settings:Sounds"], ["biaya", "Pages:Usage"], ["pengaturan", "Pages:Settings"],
      ["proyek", "Pages:Projects"], ["perangkat", "Settings:Other devices"], ["tema", "Settings:Theme"], ["ingatan", "Pages:Memory"], ["agen", "Pages:Agents"],
      ["arsip", "Pages:Workspace"], ["berkas", "Pages:Workspace"], ["obrolan", "Pages:Workspace"], ["obrolan", "Pages:Inbox"], ["bahasa", "Settings:Managers write to me in"], ["mode gelap", "Settings:Theme"],
      ["mode malam", "Settings:Theme"], ["uang", "Pages:Usage"], ["schedule", "Pages:Scheduled jobs"]];
    expect(want.filter(([q, row]) => !found(q).includes(row)).map(([q, row]) => `${q} -> ${row}, got ${found(q).join(", ")}`)).toEqual([]);
    expect(found("suara").filter((r) => r.startsWith("Settings")).length).toBeGreaterThan(1);
  });
  test("the first letters are enough", () => { expect(found("catat")).toContain("Pages:Notes"); });
  test("every page and every settings section has its words", () => {
    expect([...NAV_PAGES, ...OFF_NAV_PAGES, SETTINGS_NAV].map((p) => p.path).filter((p) => !PAGE_WORDS[p])).toEqual([]);
    expect(SECTIONS.map((s) => s.id).filter((id) => !SETTING_WORDS[id])).toEqual([]);
  });
  test("an English search gains no Indonesian noise", () => {
    expect(found("mic").filter((r) => r.startsWith("Pages"))).toEqual([]);
    expect(found("pro").filter((r) => r.startsWith("Pages"))[0]).toBe("Pages:Projects");
  });
});
