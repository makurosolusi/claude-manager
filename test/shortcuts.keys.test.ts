import { afterEach, describe, expect, test } from "bun:test";
import { formatChord, parseChord } from "../src/shortcuts/shortcuts.chord.ts";
import { isNotesShortcut } from "../src/web/lib/notes.float.ts";
import { ariaKeys, DEFAULTS, hears, isChanged, keyLabel, loadShortcuts, pressOf, problemOf, setOverrides, setRecording, type ActionId, type KeyLike } from "../src/web/lib/shortcuts.keys.ts";
import { keysOf, MORE_SHORTCUTS, TOP_SHORTCUTS, topShortcuts } from "../src/web/lib/shortcuts.list.ts";
import { isNewChatKey, isSearchKey } from "../src/web/lib/shortcuts.ts";
import { isAltShift } from "../src/web/lib/workspace.floats.ts";

const IDS = Object.keys(DEFAULTS) as ActionId[];
const ROWS = [...TOP_SHORTCUTS, ...MORE_SHORTCUTS].filter((r) => r.id);
const press = (over: Partial<ReturnType<typeof pressOf>>) => ({ key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...over });
const altShift = (letter: string) => press({ key: letter, code: `Key${letter}`, altKey: true, shiftKey: true });
const heardBy = (e: KeyLike) => IDS.filter((id) => hears(id, e));
const row = (id: ActionId) => ROWS.find((r) => r.id === id)!;

afterEach(() => { setOverrides([]); setRecording(false); });

describe("a chord as text", () => {
  test("is read and written back in one spelling", () => {
    expect(parseChord("Alt+Shift+KeyN")).toEqual({ code: "KeyN", alt: true, shift: true });
    for (const id of IDS) expect(parseChord(formatChord(DEFAULTS[id]))).toEqual(DEFAULTS[id]);
    expect(formatChord(parseChord(" Shift+Mod+Backslash ")!)).toBe("Mod+Shift+Backslash");
  });
  test("anything else is no chord", () => {
    for (const bad of ["", "+", "Alt", "Alt+", "Alt+N", "Alt+Alt+KeyN", "Hyper+KeyN", "alt+KeyN", "Alt+Escape", "Alt+toString", "constructor+KeyN", "KeyN+Alt", "Alt+KeyN+KeyM"]) expect([bad, parseChord(bad)]).toEqual([bad, null]);
  });
});

describe("the key table", () => {
  test("with no choice of his, each action has one row, and its rule alone hears its key", () => {
    expect(ROWS.map((r) => r.id!).sort()).toEqual([...IDS].sort());
    for (const mac of [true, false]) for (const r of ROWS) {
      expect(heardBy(r.press(mac))).toEqual([r.id!]);
      expect(ROWS.filter((x) => x.heard(r.press(mac), mac)).map((x) => x.id)).toEqual([r.id]);
      expect(keysOf(r, mac).join(mac ? "" : "+")).toBe(keyLabel(r.id!, mac));
    }
  });
  test("his own key takes the place of the default in the rule, the row and the labels", () => {
    setOverrides(["notes=Alt+Shift+KeyX", "reminders=Mod+KeyJ", "screenshot=Alt+Shift+KeyG"]);
    expect([isNotesShortcut(altShift("X")), isNotesShortcut(altShift("N"))]).toEqual([true, false]);
    expect([keysOf(row("notes"), true), keyLabel("notes", false), ariaKeys("notes")]).toEqual([["⌥", "⇧", "X"], "Alt+Shift+X", "Alt+Shift+X"]);
    expect([isAltShift(altShift("R"), "R"), isAltShift(press({ key: "j", code: "KeyJ", metaKey: true }), "R"), keyLabel("reminders", true)]).toEqual([false, true, "⌘J"]);
    expect([keyLabel("screenshot", false), ariaKeys("reminders")]).toEqual(["Alt+Shift+G", "Meta+J Control+J"]);
    for (const mac of [true, false]) expect(ROWS.filter((r) => !r.heard(r.press(mac), mac)).map((r) => r.id)).toEqual([]);
    expect([isChanged("notes"), isChanged("jobs")]).toEqual([true, false]);
  });
  test("every action can have another key, and its own rule hears it", () => {
    for (const id of IDS) for (const chord of ["Alt+Shift+KeyX", "Alt+KeyX", "Mod+KeyJ", "Mod+Shift+KeyX", "Mod+Shift+Digit2", "Mod+Period"]) {
      setOverrides([`${id}=${chord}`]);
      for (const mac of [true, false]) expect([id, chord, row(id).heard(row(id).press(mac), mac)]).toEqual([id, chord, true]);
    }
  });
  test("a choice that cannot be read is skipped, the last one for an action wins, and the rest apply", () => {
    setOverrides(["nothing=Alt+KeyX", "toString=Alt+KeyX", "", "jobs", "jobs=Alt+", "messages=KeyC", "files=Mod+KeyC", "notes=Alt+Shift+KeyZ", "notes=Alt+Shift+KeyX", "notes=what", "search=Mod+KeyJ=x", "rail=Alt+KeyG"]);
    expect(IDS.filter(isChanged)).toEqual(["notes", "rail"]);
    expect([keyLabel("notes", true), keyLabel("rail", true)]).toEqual(["⌥⇧X", "⌥G"]);
  });
  test("AltGr (Ctrl and Alt on Windows) types a character: no Alt key is heard", () => {
    for (const id of IDS.filter((i) => "alt" in DEFAULTS[i])) expect(heardBy({ ...pressOf(id, false), ctrlKey: true })).toEqual([]);
  });
  test("while a new key is typed in, nothing is heard", () => {
    setRecording(true);
    for (const mac of [true, false]) {
      expect(ROWS.filter((r) => r.heard(r.press(mac), mac)).map((r) => r.id)).toEqual([]);
      expect(topShortcuts(true).filter((r) => r.id && r.heard(r.press(mac), mac))).toEqual([]);
    }
    setRecording(false);
    expect(isNotesShortcut(altShift("N"))).toBe(true);
  });
  test("two actions with one key: the first in the table hears it, the other has none and its row shows none", () => {
    setOverrides(["reminders=Alt+Shift+KeyX", "notes=Alt+Shift+KeyX"]);
    expect(heardBy(altShift("X"))).toEqual(["notes"]);
    expect([keysOf(row("reminders"), true), keyLabel("reminders", false), ariaKeys("reminders")]).toEqual([[], "", undefined]);
    expect(row("reminders").heard(row("reminders").press(true), true)).toBe(false);
    setOverrides(["notes=Mod+Shift+KeyK"]); // the search hears ⌘⇧K too, as long as nobody has it
    const e = press({ key: "K", code: "KeyK", metaKey: true, shiftKey: true });
    expect([isNotesShortcut(e), isSearchKey(e)]).toEqual([true, false]);
    setOverrides([]);
    expect([isNotesShortcut(e), isSearchKey(e)]).toEqual([false, true]);
  });
  test("a Cmd key follows the typed letter (Dvorak), an Alt key the place on the keyboard", () => {
    expect(isSearchKey(press({ key: "k", code: "KeyV", metaKey: true }))).toBe(true);
    expect(isSearchKey(press({ key: "t", code: "KeyK", metaKey: true }))).toBe(false);
    expect(heardBy(press({ key: "b", code: "KeyN", altKey: true, shiftKey: true }))).toEqual(["notes"]);
  });
  test("an app window keeps Cmd+N for a new chat beside his own key, which the sheet shows", () => {
    setOverrides(["newChat=Alt+Shift+KeyX"]);
    const n = press({ key: "n", code: "KeyN", metaKey: true });
    expect([isNewChatKey(n, true), isNewChatKey(n, false), isNewChatKey(altShift("X"), true)]).toEqual([true, false, true]);
    expect(keysOf(topShortcuts(true).find((r) => r.id === "newChat")!, true)).toEqual(["⌥", "⇧", "X"]);
  });
});

describe("whether an action can have a key", () => {
  const of = (id: ActionId, chord: string) => problemOf(id, parseChord(chord)!);
  test("says why not", () => {
    expect([of("notes", "Alt+Shift+KeyX"), of("notes", "Alt+Shift+KeyN"), of("notes", "Alt+Shift+KeyR")]).toEqual([null, null, { why: "used", by: "reminders" }]);
    for (const chord of ["KeyX", "Shift+KeyX"]) expect(of("notes", chord)).toEqual({ why: "bare" });
    const browser = [..."WTQCVXAZNRLF"].map((l) => `Mod+Key${l}`).concat([..."DEF"].map((l) => `Alt+Key${l}`), [..."BIT"].map((l) => `Alt+Shift+Key${l}`), ["Mod+Alt+KeyX", "Mod+Digit1", "Alt+Digit1"], [..."NTW"].map((l) => `Mod+Shift+Key${l}`));
    for (const chord of browser) expect([chord, of("notes", chord)]).toEqual([chord, { why: "browser" }]);
  });
  test("a key he freed can be used, and no default has a problem of its own", () => {
    for (const id of IDS) expect([id, problemOf(id, DEFAULTS[id])]).toEqual([id, null]);
    setOverrides(["notes=Alt+Shift+KeyX"]);
    expect([of("reminders", "Alt+Shift+KeyN"), of("reminders", "Alt+Shift+KeyX")]).toEqual([null, { why: "used", by: "notes" }]);
  });
});

describe("his choices come from the settings API", () => {
  const real = { fetch: globalThis.fetch, window: Object.getOwnPropertyDescriptor(globalThis, "window"), error: console.error, warn: console.warn };
  const said: unknown[] = [];
  let stop = () => {};
  /** Starts the reading with these answers, one per read; a read past them never ends. */
  function start(answers: (() => Promise<Response>)[]) {
    said.length = 0;
    console.error = console.warn = (...a: unknown[]) => void said.push(a);
    const target = new EventTarget();
    (globalThis as { window?: unknown }).window = target;
    globalThis.fetch = (() => (answers.shift() ?? (() => new Promise<Response>(() => {})))()) as unknown as typeof fetch;
    stop = loadShortcuts();
    return { focus: () => target.dispatchEvent(new Event("focus")) };
  }
  const answer = (settings: unknown[]) => async () => Response.json({ settings, etag: "e", local: true });
  const choice = (...value: unknown[]) => answer([{ key: "shortcuts", value }]);
  const settle = () => Bun.sleep(5);
  afterEach(() => {
    stop();
    globalThis.fetch = real.fetch; console.error = real.error; console.warn = real.warn;
    // An own `window: undefined` left behind would break later files.
    if (real.window) Object.defineProperty(globalThis, "window", real.window);
    else delete (globalThis as { window?: unknown }).window;
  });

  test("defaults before the answer, his keys after it, read again on focus", async () => {
    const w = start([choice("notes=Alt+Shift+KeyX", 7), choice("notes=Alt+Shift+KeyY")]);
    expect(keyLabel("notes", true)).toBe("⌥⇧N");
    await settle();
    expect(keyLabel("notes", true)).toBe("⌥⇧X");
    w.focus();
    await settle();
    expect(keyLabel("notes", true)).toBe("⌥⇧Y");
  });
  test("no such setting, a hidden one, a refusal or no server: the defaults, and not a word", async () => {
    const refused = async () => Response.json({ error: "no" }, { status: 403 });
    for (const a of [answer([]), answer([{ key: "shortcuts", value: null, hidden: true }]), refused, () => Promise.reject(new TypeError("Failed to fetch"))]) {
      start([a]);
      await settle();
      expect([IDS.filter(isChanged), said]).toEqual([[], []]);
      stop();
    }
  });
  test("a server that goes away leaves his keys, and a late answer never undoes a newer choice", async () => {
    let late = (_: Response) => {};
    const w = start([choice("notes=Alt+Shift+KeyX"), () => Promise.reject(new TypeError("Failed to fetch")), () => new Promise<Response>((r) => { late = r; })]);
    await settle();
    w.focus();
    await settle();
    expect(keyLabel("notes", true)).toBe("⌥⇧X");
    w.focus();
    setOverrides(["notes=Alt+Shift+KeyY"]);
    late(await choice("notes=Alt+Shift+KeyX")());
    await settle();
    expect(keyLabel("notes", true)).toBe("⌥⇧Y");
  });
});

test("the box keys come last: a key he chose before them stays with its action", () => {
  expect(IDS.slice(-3).map((id) => [id, keyLabel(id, false)])).toEqual([["box", "Alt+Shift+M"], ["question", "Alt+Shift+Q"], ["attach", "Alt+Shift+U"]]);
  setOverrides(["notes=Alt+Shift+KeyM"]);
  expect([heardBy(altShift("M")), keyLabel("box", false)]).toEqual([["notes"], ""]);
});
