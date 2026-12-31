import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { TakenKey } from "../src/server/keys.types.ts";
import { SHORTCUT_ACTIONS, SHORTCUT_SETTINGS } from "../src/shortcuts/shortcuts.config.ts";
import { chordOfPress, SHORTCUT_GROUPS, ShortcutsSettings } from "../src/web/components/shortcuts.settings.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetSoundRing } from "../src/web/lib/sound.ring.ts";
import { shortcutItems } from "../src/web/lib/palette.shortcuts.ts";
import type { ConfigView } from "../src/web/lib/settings.client.ts";
import { actionOf, DEFAULTS, keyLabel, setOverrides, setRecording } from "../src/web/lib/shortcuts.keys.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const restore = installTinyDom();
const oldFetch = globalThis.fetch;
const oldPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });

// The window's listeners, in the order they were added; the tiny page has none of its own.
type Fn = (e: unknown) => void;
let heard: [string, Fn][] = [];
const oldListen = { addEventListener: window.addEventListener, removeEventListener: window.removeEventListener };
Object.assign(window, {
  addEventListener: (type: string, fn: Fn) => void heard.push([type, fn]),
  removeEventListener: (type: string, fn: Fn) => { heard = heard.filter(([t, f]) => t !== type || f !== fn); },
});
/** Sends an event as the window does; true when the page behind (a listener added later) would still see it. */
function fire(type: string, props: object): boolean {
  let through = true;
  const e = { target: null, repeat: false, preventDefault() {}, stopImmediatePropagation() { through = false; }, ...props };
  flushSync(() => { for (const [t, fn] of [...heard]) if (through && t === type) fn(e); });
  return through;
}
const HELD = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
const key = (k: string, code: string, held: Partial<typeof HELD> = {}) => ({ key: k, code, ...HELD, ...held });
const ALT_SHIFT = { altKey: true, shiftKey: true };
const X = key("˛", "KeyX", ALT_SHIFT), R = key("‰", "KeyR", ALT_SHIFT), ESC = key("Escape", "Escape");

/** The server's side of `/api/config`. */
let stored: string[], version: number, puts: unknown[], broken: boolean, coarse: boolean;
const viewNow = (lock?: string) => ({
  etag: `v${version}`,
  settings: [{ key: "shortcuts", type: "list", value: stored, default: [], ...(lock ? { lock } : {}) }, { key: "shortcutsOutside", type: "bool", value: outsideOn, default: true, ...(lock ? { lock } : {}) }],
}) as unknown as ConfigView;
/** The stored switch and the server's side of `/api/shortcuts/outside`; null = an older server without it. */
let outsideOn: boolean, outside: { works: boolean; failed: boolean; taken: TakenKey[] } | null, reads: number;
let box: HTMLElement, root: Root;

beforeEach(() => {
  [stored, version, puts, broken, coarse, heard] = [[], 1, [], false, false, []];
  [outsideOn, outside, reads] = [true, { works: false, failed: false, taken: [] }, 0];
  resetSession();
  resetSoundRing();
  Object.assign(globalThis, { location: { protocol: "http:", host: "127.0.0.1:5757", hostname: "127.0.0.1", port: "5757", hash: "" } });
  setOverrides([]);
  Object.assign(globalThis, { matchMedia: () => ({ matches: coarse, addEventListener() {}, removeEventListener() {} }) });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("/api/shortcuts/outside")) {
      reads++;
      return outside ? Response.json(outside) : Response.json({ error: "not found" }, { status: 404 });
    }
    if (!String(url).startsWith("/api/config")) return Response.json({ token: "t", write: true });
    if (init?.method !== "PUT") return Response.json(viewNow());
    const body = JSON.parse(String(init.body)) as { key: string; value?: string[] | boolean };
    puts.push(body);
    if (broken) return Response.json({ error: "disk full" }, { status: 500 });
    if (new Headers(init.headers).get("If-Match") !== `v${version}`) return Response.json({ error: "stale" }, { status: 412 });
    if (body.key === "shortcutsOutside") outsideOn = body.value !== false;
    else stored = (body.value as string[] | undefined) ?? [];
    version++;
    return Response.json(viewNow());
  }) as typeof fetch;
  box = tinyBox();
  root = createRoot(box);
});
afterEach(() => { flushSync(() => root.unmount()); setRecording(false); setOverrides([]); });
afterAll(async () => {
  await saved(); // React's last effects still read `window`
  Object.assign(window, oldListen);
  globalThis.fetch = oldFetch;
  if (oldPlatform) Object.defineProperty(navigator, "platform", oldPlatform); else delete (navigator as { platform?: string }).platform;
  restore();
});

const draw = (view: ConfigView = viewNow(), write = true) =>
  flushSync(() => root.render(<ShortcutsSettings write={write} config={{ view, error: undefined, reload: () => undefined }} />));
/** Loads the page as it is after a start with these entries stored. */
const start = (entries: string[]) => { stored = entries; setOverrides(entries); draw(); };
const click = (what: string) => flushSync(() => press(box, what));
const listen = (name: string) => click(`Change the shortcut for ${name}`);
const saved = () => Bun.sleep(20);
const text = () => box.textContent ?? "";

test("case 1: a good key is saved with one request, and the page and the search show it", async () => {
  start([]);
  expect(text()).not.toContain("Reset");
  listen("Notes");
  expect(text()).toContain("Press the new keys");
  fire("keydown", key("Shift", "ShiftLeft", { shiftKey: true }));
  expect(text()).toContain("⇧…");
  expect(fire("keydown", X)).toBe(false);
  await saved();
  expect(puts).toEqual([{ key: "shortcuts", value: ["notes=Alt+Shift+KeyX"] }]);
  expect(keyLabel("notes", true)).toBe("⌥⇧X");
  expect(text()).toContain("Notes⌥⇧XReset");
  expect(text()).toContain("Reset all");
  expect(shortcutItems("⌥⇧X", true, true).map((i) => i.id)).toEqual(["key:notes"]);
  expect(actionOf(X)).toBe("notes"); // it no longer records
});

test("case 2: the key of another action is refused with its name; Swap changes both in one request", async () => {
  start([]);
  listen("Notes");
  fire("keydown", R);
  expect(text()).toContain("This is the key for Reminders.");
  expect(text()).toContain("⌥⇧…"); // still listening
  expect(puts).toEqual([]);
  click("Swap");
  await saved();
  expect(puts).toEqual([{ key: "shortcuts", value: ["notes=Alt+Shift+KeyR", "reminders=Alt+Shift+KeyN"] }]);
  expect([keyLabel("notes", true), keyLabel("reminders", true)]).toEqual(["⌥⇧R", "⌥⇧N"]);
});

test("case 3: Esc keeps the old key, and the page behind does not see it, nor its repeats", () => {
  start([]);
  listen("Notes");
  expect(fire("keydown", ESC)).toBe(false);
  expect(text()).not.toContain("Press the new keys");
  expect(fire("keydown", { ...ESC, repeat: true })).toBe(false);
  expect(fire("keydown", ESC)).toBe(true);
  expect([puts.length, keyLabel("notes", true)]).toEqual([0, "⌥⇧N"]);
});

test("case 4: the key of Search is refused and does not reach the page; so do bare, browser and unknown keys", () => {
  start([]);
  listen("Notes");
  const why = [
    [key("k", "KeyK", { metaKey: true }), "This is the key for "], [key("x", "KeyX"), "Add Alt, Cmd or Ctrl."],
    [key("t", "KeyT", { metaKey: true }), "The browser keeps this key."], [key("F5", "F5", { altKey: true }), "Use a letter, a digit or a sign."],
  ] as const;
  for (const [e, says] of why) {
    expect(fire("keydown", e)).toBe(false);
    expect(actionOf(e)).toBeNull();
    expect(text()).toContain(says);
  }
  expect(puts).toEqual([]);
});

test("case 5: broken entries are ignored, and gone with the next save", async () => {
  start(["nope=Alt+KeyX", "notes", "jobs=Alt+", "rail=Alt+Shift+KeyX"]);
  expect(text()).toContain("⌥⇧X");
  listen("Notes");
  fire("keydown", key("y", "KeyY", ALT_SHIFT));
  await saved();
  expect(stored.toSorted()).toEqual(["notes=Alt+Shift+KeyY", "rail=Alt+Shift+KeyX"]);
});

test("case 6: no buttons on a touch screen, a read-only page or a locked setting; every row stays", () => {
  const shows = () => [text().includes("Change"), text().includes("Notes"), text().includes("Fixed keys")];
  coarse = true;
  start([]);
  expect(shows()).toEqual([false, true, true]);
  coarse = false;
  draw(viewNow(), false);
  expect(shows()).toEqual([false, true, true]);
  draw(viewNow("computer"));
  expect(shows()).toEqual([false, true, true]);
  draw();
  expect(shows()).toEqual([true, true, true]);
});

test("case 7: Reset gives one key back; Reset all gives all back, and Undo returns them", async () => {
  const mine = ["notes=Alt+Shift+KeyX", "jobs=Alt+Shift+KeyY"];
  start(mine);
  click("Reset"); // Notes stands above Jobs
  await saved();
  expect(stored).toEqual(["jobs=Alt+Shift+KeyY"]);
  click("Reset all");
  await saved();
  expect(puts.at(-1)).toEqual({ key: "shortcuts", reset: true });
  expect(keyLabel("jobs", true)).toBe("⌥⇧J");
  expect(text()).not.toContain("Reset all");
  click("Undo");
  await saved();
  expect(stored).toEqual(["jobs=Alt+Shift+KeyY"]);
  expect(keyLabel("jobs", true)).toBe("⌥⇧Y");
});

test("settings changed elsewhere: read again, both changes are kept", async () => {
  start([]);
  [stored, version] = [["jobs=Alt+Shift+KeyY"], 2];
  listen("Notes");
  fire("keydown", X);
  await saved();
  expect(puts).toHaveLength(2);
  expect(stored.toSorted()).toEqual(["jobs=Alt+Shift+KeyY", "notes=Alt+Shift+KeyX"]);
});

test("the key went to another action elsewhere: refused with Swap, not taken away", async () => {
  start([]);
  [stored, version] = [["jobs=Alt+Shift+KeyX"], 2];
  listen("Notes");
  fire("keydown", X);
  await saved();
  expect(text()).toContain("This is the key for ");
  expect(text()).toContain("Swap");
  expect(stored).toEqual(["jobs=Alt+Shift+KeyX"]);
});

test("a failed save keeps the old key and says so", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    start([]);
    broken = true;
    listen("Notes");
    fire("keydown", X);
    await saved();
    expect(text()).toContain("Not saved. Try again.");
    expect(text()).toContain("Notes⌥⇧N"); // ⌥⇧X itself stands lower down, as a terminal's own key
    expect(keyLabel("notes", true)).toBe("⌥⇧N");
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

test("the recorder stops when the page, the row or the window is left", () => {
  const K = key("k", "KeyK", { metaKey: true });
  const leave = [() => fire("pointerdown", {}), () => fire("focusin", {}), () => fire("blur", {}), () => flushSync(() => root.unmount())];
  for (const go of leave) {
    start([]);
    listen("Notes");
    expect(actionOf(K)).toBeNull();
    go();
    expect(fire("keydown", K)).toBe(true);
    expect(actionOf(K)).toBe("search");
  }
  root = createRoot(box = tinyBox());
});

test("with Cmd the typed letter counts (Dvorak), with Alt the place of the key", () => {
  expect(chordOfPress(key("k", "KeyV", { metaKey: true }))).toEqual({ code: "KeyK", mod: true });
  expect(chordOfPress(key("˚", "KeyV", { altKey: true }))).toEqual({ code: "KeyV", alt: true });
  expect(chordOfPress(key(",", "KeyW", { ctrlKey: true }))).toEqual({ code: "Comma", mod: true });
  expect(chordOfPress(key("|", "Backslash", { metaKey: true, shiftKey: true }))).toEqual({ code: "Backslash", mod: true, shift: true });
});

test("every action has one row and is known to the setting", () => {
  const ids = Object.keys(DEFAULTS).toSorted();
  expect(Object.values(SHORTCUT_GROUPS).flat().toSorted() as string[]).toEqual(ids);
  expect([...SHORTCUT_ACTIONS].toSorted() as string[]).toEqual(ids);
  start([]);
  for (const id of ids) expect(markupOf(box)).toContain(`data-spot="shortcut-${id}"`);
});

test("the search finds an action by name, by a word for all, and by its key; Enter opens its row", () => {
  const first = (q: string) => shortcutItems(q, true, true)[0];
  expect(first("notes")).toMatchObject({ id: "key:notes", group: "Shortcuts", shortcut: "⌥⇧N", href: "#/settings/shortcuts?focus=shortcut-notes" });
  expect(first("catatan")?.id).toBe("key:notes");
  for (const q of ["⌥V", "alt v", "option v", "alt+v"]) expect(first(q)?.id).toBe("key:dictate");
  for (const q of ["shortcut", "keyboard", "pintasan", "tombol"]) expect(shortcutItems(q)).toHaveLength(SHORTCUT_ACTIONS.length);
  expect(shortcutItems("")).toEqual([]);
});

test("the key that ends a conversation: under the one that starts it, found by name and key, changed, swapped and given back", async () => {
  const E = key("´", "KeyE", ALT_SHIFT), V = key("◊", "KeyV", ALT_SHIFT);
  const [name, start_] = ["End the conversation", "Start or pause a conversation"];
  start([]);
  expect(text()).toContain(`${start_}⌥⇧VChange${name}⌥⇧EChange`);
  for (const q of ["end the conversation", "akhiri percakapan", "⌥⇧E", "alt shift e"]) expect(shortcutItems(q, true, true)[0]?.id).toBe("key:endConversation");
  await SHORTCUT_SETTINGS[0]!.check!("endConversation=Alt+Shift+KeyX");
  expect(actionOf(E)).toBe("endConversation");
  listen(name);
  expect(actionOf(E)).toBeNull(); // typed in now, so it ends nothing
  fire("keydown", X);
  await saved();
  expect([stored, actionOf(X), actionOf(E)]).toEqual([["endConversation=Alt+Shift+KeyX"], "endConversation", null]);
  click("Reset");
  await saved();
  expect([stored, actionOf(E)]).toEqual([[], "endConversation"]);
  listen(name);
  fire("keydown", V);
  expect(text()).toContain(`This is the key for ${start_}.`);
  click("Swap");
  await saved();
  expect([actionOf(V), actionOf(E)]).toEqual(["endConversation", "conversation"]);
});

test("the box keys: the setting takes a key for them, and the search shows it", async () => {
  const setting = SHORTCUT_SETTINGS[0]!;
  for (const id of ["box", "question", "attach"]) await setting.check!(`${id}=Alt+Shift+KeyX`);
  setOverrides(["question=Alt+Shift+KeyX"]);
  expect(shortcutItems("just a question", true, true)[0]).toMatchObject({ id: "key:question", shortcut: "⌥⇧X" });
  expect(shortcutItems("lampirkan", true, true)[0]).toMatchObject({ id: "key:attach", shortcut: "⌥⇧U" });
});

describe("keys in other apps", () => {
  const HELP = "Hold Control as well, such as ⌃⌥V to dictate. Pausing a reply works only on this page.";
  const hears = (taken: TakenKey[] = [], failed = false) => ({ works: true, failed, taken });
  const DICTATE: TakenKey = { id: "dictate", code: "KeyV", mods: ["ctrl", "alt"], why: "app" };
  const REPLIES: TakenKey = { id: "replies", code: "KeyS", mods: ["ctrl", "alt", "shift"], why: "system" };
  const toggle = () => click("Also in other apps");
  const checked = () => /aria-checked="(\w+)"/.exec(markupOf(box))?.[1];
  /** The page's own timers: the 10 s reading and the one 3 s after a save are run by hand. */
  let every: () => void, afterSave: (() => void)[];
  let spies: { mockRestore(): void }[] = [];
  beforeEach(() => {
    afterSave = [];
    const interval = globalThis.setInterval, timeout = globalThis.setTimeout;
    spies = [
      spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms: number) => (ms === 10_000 ? void (every = fn) : interval(fn, ms))) as typeof setInterval),
      spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms: number) => (ms === 3_000 ? void afterSave.push(fn) : timeout(fn, ms))) as typeof setTimeout),
    ];
  });
  afterEach(() => spies.forEach((s) => s.mockRestore()));
  const open = async (state: NonNullable<typeof outside>, view = viewNow()) => { outside = state; draw(view); await saved(); };

  test("a host that cannot hear the keys draws the page as before", async () => {
    outside = null;
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    draw();
    await saved();
    const before = markupOf(box);
    warn.mockRestore();
    outside = { works: false, failed: false, taken: [] };
    every();
    await saved();
    expect(markupOf(box)).toBe(before);
    expect(text()).not.toContain("other apps");
  });

  test("the row is last in Voice, with the switch on and no warning", async () => {
    await open(hears());
    expect(text()).toContain(`Pause or go on with the reply being read aloud⌥⇧PChangeAlso in other apps${HELP}OnEverywhere`);
    expect(checked()).toBe("true");
    expect(text()).not.toContain("another Mac");
    expect(text()).not.toContain("another app.");
  });

  test("a page elsewhere says which Mac hears them; the user's own dictate key is written", async () => {
    Object.assign(globalThis, { location: { protocol: "https:", host: "mac.local", hostname: "mac.local", port: "", hash: "" } });
    stored = ["dictate=Alt+Shift+KeyD"];
    setOverrides(stored);
    await open(hears());
    expect(text()).toContain("such as ⌃⌥⇧D to dictate. Pausing a reply works only on this page. This switch is for the Mac this dashboard runs on; another Mac uses its own.");
  });

  test("a taken key is said under its action until the next reading no longer has it", async () => {
    await open(hears([DICTATE, REPLIES]));
    expect(text()).toContain("Change⌃⌥V is used by another app. Choose another key.");
    expect(text()).toContain("macOS uses ⌃⌥⇧S. Choose another key.");
    outside = hears();
    every();
    await saved();
    expect(text()).not.toContain("Choose another key.");
  });

  test("a changed key is never called taken because of the old one, also while the server still answers about that", async () => {
    await open(hears([DICTATE, REPLIES]));
    listen("Dictate (tap, or hold while you talk)");
    fire("keydown", X);
    for (const wait of [saved, async () => afterSave.at(-1)!(), saved]) {
      await wait();
      expect(text()).toContain("⌥⇧X");
      expect(text()).not.toContain("used by another app");
      expect(text()).toContain("macOS uses ⌃⌥⇧S.");
    }
    expect(reads).toBe(2);
    // The new key can be taken too; then it is said with its own name.
    outside = hears([{ ...DICTATE, code: "KeyX", mods: ["ctrl", "alt", "shift"] }]);
    every();
    await saved();
    expect(text()).toContain("⌃⌥⇧X is used by another app.");
    expect(text()).not.toContain("macOS uses");
  });

  test("an error of the row comes before the taken line", async () => {
    await open(hears([DICTATE]));
    listen("Dictate (tap, or hold while you talk)");
    fire("keydown", R);
    expect(text()).toContain("This is the key for Reminders.");
    expect(text()).not.toContain("used by another app");
  });

  test("switching off stores false and drops the taken lines at once; on resets", async () => {
    await open(hears([DICTATE], true));
    toggle();
    expect(checked()).toBe("false");
    expect(text()).not.toContain("used by another app");
    expect(text()).not.toContain("can't be heard");
    await saved();
    expect(puts).toEqual([{ key: "shortcutsOutside", value: false }]);
    expect(afterSave).toHaveLength(1);
    draw(viewNow());
    toggle();
    await saved();
    expect(puts.at(-1)).toEqual({ key: "shortcutsOutside", reset: true });
    expect(checked()).toBe("true");
  });

  test("a stale page reads the settings again and sends once more", async () => {
    await open(hears());
    version = 2;
    toggle();
    await saved();
    expect([puts.length, outsideOn, checked()]).toEqual([2, false, "false"]);
  });

  test("a failed save moves the switch back and says so", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await open(hears());
      broken = true;
      toggle();
      await saved();
      expect(checked()).toBe("true");
      expect(text()).toContain("Not saved. Try again.");
    } finally {
      warn.mockRestore();
    }
  });

  test("Reset all leaves the switch alone", async () => {
    [outsideOn, stored] = [false, ["notes=Alt+Shift+KeyX"]];
    setOverrides(stored);
    await open(hears());
    click("Reset all");
    await saved();
    expect(puts).toEqual([{ key: "shortcuts", reset: true }]);
    expect(outsideOn).toBe(false);
  });

  test("a read-only page or a locked setting cannot move it; a touch screen can", async () => {
    const disabled = () => /<BUTTON[^>]*disabled=""[^>]*role="switch"/.test(markupOf(box));
    await open(hears());
    draw(viewNow(), false);
    expect(disabled()).toBe(true);
    draw(viewNow("this-computer"));
    expect(disabled()).toBe(true);
    coarse = true;
    draw();
    expect(disabled()).toBe(false);
  });

  test("an older server gives no row and one warning, however often it is asked", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      outside = null;
      draw();
      await saved();
      every();
      await saved();
      expect(reads).toBe(2);
      expect(text()).not.toContain("other apps");
      expect(text()).not.toContain("Not saved");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("a listener that gave up is said until a reading says it started", async () => {
    await open(hears([], true));
    expect(text()).toContain("The keys can't be heard right now. Trying again by itself.");
    outside = hears();
    every();
    await saved();
    expect(text()).not.toContain("can't be heard");
  });

  test("a hidden page asks for nothing", async () => {
    const page = document as unknown as { visibilityState: string };
    page.visibilityState = "hidden";
    try {
      await open(hears());
      every();
      await saved();
      expect(reads).toBe(0);
    } finally {
      page.visibilityState = "visible";
    }
  });
});
