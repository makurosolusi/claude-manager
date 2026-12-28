// The shortcuts sheet's list (`?`), downloaded with the sheet. Each row holds the key press itself and the rule that listens for it
// (shortcuts.ts), never a written-down name: the sheet draws the keys from the press, and a test sends every press to its rule, so a
// changed shortcut cannot leave an old line here.
import { words } from "../../lang/lang.ts";
import { isNotesShortcut } from "./notes.float.ts";
import { isWorkingShortcut } from "./presence.menu.ts";
import { isScreenshotKey } from "./screenshot.keys.ts";
import { shellShortcut } from "./shell.routes.ts";
import { answerKeyOf, isAnswerFocusKey, isFilesKey, isHelpKey, isNewChatKey, isSearchKey, isSpeechPauseKey, messageKeyOf, type Press } from "./shortcuts.ts";
import { FLOAT_LABEL, isAltShift } from "./workspace.floats.ts";
import { isOpenFolderKey } from "./workspace.folders.ts";
import { tabForAltKey } from "./workspace.panel.ts";
import { sidebarKey } from "./workspace.sidebar.keys.ts";
import { trayKey } from "./workspace.tray.ts";

export interface Shortcut {
  what: string;
  /** The press, on a Mac or elsewhere. */
  press: (mac: boolean) => Press;
  /** The rule the page listens with. */
  heard: (e: Press, mac: boolean) => boolean;
  /** Drawn instead of the one key of the press: the row stands for several ("1–5"). */
  keyText?: string;
}

const NONE = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
const codeOf = (key: string): string => (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key === "\\" ? "Backslash" : key === "," ? "Comma" : key === "?" ? "Slash" : key);
const plain = (key: string, over: Partial<Press> = {}) => (): Press => ({ ...NONE, key, code: codeOf(key), ...over });
const cmd = (key: string, over: Partial<Press> = {}) => (mac: boolean): Press => ({ ...plain(key)(), metaKey: mac, ctrlKey: !mac, ...over });
const alt = (key: string) => plain(key, { altKey: true });
const altShift = (key: string) => plain(key, { altKey: true, shiftKey: true });

const PAGE = { editable: false, inSidebar: true };
const sidebar = (kind: NonNullable<ReturnType<typeof sidebarKey>>["kind"]) => (e: Press) => sidebarKey(e, PAGE)?.kind === kind;

const SAY = words(
  {
    search: "Search everything", newChat: "New chat", findProject: "Find a project", nextNeeds: "Next chat that needs you", files: "Files and tools", notes: "Notes",
    reminders: "Reminders", messages: "Messages", thisList: "This list", working: "Who is working", settings: "Settings", screenshot: "Take a screenshot",
    openFolder: "Open a folder", byPlace: "Go to a project by its place", byTab: "Go to a tab of files and tools", chats: "Show or fold the chats",
    rail: "Compact or wide chats", collapse: "Collapse the projects", menu: "Collapse the menu on the left", approval: "Go to the newest approval",
    answer: "Allow or refuse, on that approval", message: "Next or previous message", newest: "Newest message", speech: "Pause the voice, or go on", minimize: "Minimize the chat",
  },
  {
    search: "Cari semuanya", newChat: "Chat baru", findProject: "Cari proyek", nextNeeds: "Chat berikutnya yang menunggu Anda", files: "File dan tools", notes: "Notes",
    reminders: "Reminders", messages: "Messages", thisList: "List ini", working: "Siapa yang sedang bekerja", settings: "Settings", screenshot: "Ambil screenshot",
    openFolder: "Buka folder", byPlace: "Buka proyek menurut urutannya", byTab: "Buka tab file dan tools", chats: "Tampilkan atau lipat chat",
    rail: "Chat ringkas atau lebar", collapse: "Lipat proyek", menu: "Lipat menu di kiri", approval: "Ke persetujuan terbaru",
    answer: "Izinkan atau tolak, di persetujuan itu", message: "Pesan berikutnya atau sebelumnya", newest: "Pesan terbaru", speech: "Jeda suara, atau lanjutkan", minimize: "Kecilkan chat",
  },
);

/** A row whose label is read when it is drawn, never at load. */
const item = (label: keyof ReturnType<typeof SAY>, rest: Omit<Shortcut, "what">): Shortcut => ({ get what() { return SAY()[label]; }, ...rest });

const NEW_CHAT = item("newChat", { press: cmd("o", { shiftKey: true }), heard: (e) => isNewChatKey(e, false) });

/** The ten that help most, most used first. */
export const TOP_SHORTCUTS: readonly Shortcut[] = [
  item("search", { press: cmd("k"), heard: isSearchKey }),
  NEW_CHAT,
  item("findProject", { press: cmd("p"), heard: sidebar("find") }),
  item("nextNeeds", { press: alt("n"), heard: sidebar("next-needs") }),
  item("files", { press: cmd("b"), heard: isFilesKey }),
  item("notes", { press: altShift("n"), heard: isNotesShortcut }),
  item("reminders", { press: altShift("r"), heard: (e) => isAltShift(e, "R") }),
  { get what() { return FLOAT_LABEL.jobs; }, press: altShift("j"), heard: (e) => isAltShift(e, "J") },
  item("messages", { press: altShift("c"), heard: (e) => isAltShift(e, "C") }),
  item("thisList", { press: plain("?", { shiftKey: true }), heard: (e) => isHelpKey(e, null, false) }),
];

/** The first ten as this window hears them: an app window's New chat is written as ⌘N. */
export const topShortcuts = (app: boolean): readonly Shortcut[] =>
  app ? TOP_SHORTCUTS.map((s) => (s === NEW_CHAT ? { what: s.what, press: cmd("n"), heard: (e: Press) => isNewChatKey(e, true) } : s)) : TOP_SHORTCUTS;

/** The other page-wide ones, behind "Show all". Keys of one list or editor are written where they work. */
export const MORE_SHORTCUTS: readonly Shortcut[] = [
  item("working", { press: altShift("w"), heard: isWorkingShortcut }),
  item("settings", { press: cmd(","), heard: (e) => shellShortcut(e, null) === "settings" }),
  item("screenshot", { press: cmd("s", { shiftKey: true }), heard: (e, mac) => isScreenshotKey({ ...e, target: null }, mac ? "MacIntel" : "Win32") }),
  item("openFolder", { press: cmd("o"), heard: (e) => isOpenFolderKey(e, null, false) }),
  item("byPlace", { press: cmd("1"), heard: sidebar("jump"), keyText: "1–9" }),
  item("byTab", { press: alt("1"), heard: (e) => tabForAltKey(e) !== null, keyText: "1–5" }),
  item("chats", { press: alt("h"), heard: sidebar("chats") }),
  item("rail", { press: alt("l"), heard: sidebar("rail") }),
  item("collapse", { press: cmd("\\", { shiftKey: true }), heard: sidebar("collapse") }),
  item("menu", { press: cmd("\\"), heard: (e) => shellShortcut(e, null) === "sidebar" }),
  item("minimize", { press: alt("m"), heard: (e) => trayKey(e, false) }),
  item("speech", { press: altShift("p"), heard: isSpeechPauseKey }),
  item("approval", { press: altShift("a"), heard: isAnswerFocusKey }),
  item("answer", { press: plain("y"), heard: (e) => answerKeyOf(e) === "allow", keyText: "Y / N" }),
  item("message", { press: plain("j"), heard: (e) => messageKeyOf(e, null) === "next", keyText: "J / K" }),
  item("newest", { press: plain("g"), heard: (e) => messageKeyOf(e, null) === "newest" }),
];

/** The keys of a press as the owner reads them: ["⌘", "⇧", "O"] on a Mac, ["Ctrl", "Shift", "O"] elsewhere. */
export function keysOf(s: Pick<Shortcut, "press" | "keyText">, mac: boolean): string[] {
  const e = s.press(mac);
  const mods = [e.ctrlKey && "Ctrl", e.altKey && (mac ? "⌥" : "Alt"), e.metaKey && "⌘", e.shiftKey && e.key !== "?" && (mac ? "⇧" : "Shift")].filter((x) => x !== false);
  return [...(mac && e.metaKey ? ["⌘", ...mods.filter((m) => m !== "⌘")] : mods), s.keyText ?? e.key.toUpperCase()];
}
