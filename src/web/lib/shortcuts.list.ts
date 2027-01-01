// The shortcuts sheet's list (`?`), downloaded with the sheet. Each row holds the key press itself (shortcuts.keys.ts) and the rule that
// listens for it (shortcuts.ts), never a written-down name: the sheet draws the keys from the press, and a test sends every press to its
// rule, so a changed shortcut cannot leave an old line here.
import { words } from "../../lang/lang.ts";
import { isNotesShortcut } from "./notes.float.ts";
import { isWorkingShortcut } from "./presence.menu.ts";
import { isScreenshotKey } from "./screenshot.keys.ts";
import { shellShortcut } from "./shell.routes.ts";
import { DEFAULTS, hears, isChanged, pressFor, pressOf, useKeyLabel, type ActionId } from "./shortcuts.keys.ts";
import { answerKeyOf, APP_NEW_CHAT, isAnswerFocusKey, isFilesKey, isHelpKey, isNewChatKey, isSearchKey, isSpeechPauseKey, messageKeyOf, type Press } from "./shortcuts.ts";
import { FLOAT_LABEL, isAltShift } from "./workspace.floats.ts";
import { isOpenFolderKey } from "./workspace.folders.ts";
import { layoutKey, type LayoutKey } from "./terminal.layout.keys.ts";
import { tabForAltKey } from "./workspace.panel.ts";
import { sidebarKey } from "./workspace.sidebar.keys.ts";
import { trayKey } from "./workspace.tray.ts";

export interface Shortcut {
  /** The action in the key table; none for a row that stands for several keys or a bare one, which stays as it is. */
  id?: ActionId;
  what: string;
  /** The press, on a Mac or elsewhere; an empty one (`key: ""`) when another action has the key. */
  press: (mac: boolean) => Press;
  /** The rule the page listens with. */
  heard: (e: Press, mac: boolean) => boolean;
  /** Drawn instead of the one key of the press: the row stands for several ("1–5"). */
  keyText?: string;
}

const NONE = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
const codeOf = (key: string): string => (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key === "?" ? "Slash" : key);
const plain = (key: string, over: Partial<Press> = {}) => (): Press => ({ ...NONE, key, code: codeOf(key), ...over });

const PAGE = { editable: false, inSidebar: true };
const sidebar = (kind: NonNullable<ReturnType<typeof sidebarKey>>["kind"]) => (e: Press) => sidebarKey(e, PAGE)?.kind === kind;

const SAY = words(
  {
    search: "Search everything", newChat: "New chat", findProject: "Find a project", nextNeeds: "Next chat that needs you", files: "Files and tools", notes: "Notes",
    reminders: "Reminders", messages: "Messages", thisList: "This list", working: "Who is working", settings: "Settings", screenshot: "Take a screenshot",
    openFolder: "Open a folder", byPlace: "Go to a project by its place", byTab: "Go to a tab of files and tools", chats: "Show or fold the chats",
    rail: "Compact or wide chats", collapse: "Collapse the projects", menu: "Collapse the menu on the left", approval: "Go to the newest approval",
    answer: "Allow or refuse, on that approval", message: "Next or previous message", newest: "Newest message", speech: "Pause or go on with the reply being read aloud", minimize: "Minimize the chat",
    dictate: "Dictate (tap, or hold while you talk)", conversation: "Start or pause a conversation", endConversation: "End the conversation", replies: "Voice replies on or off",
    wake: "Call the manager", box: "Go to the message box", question: "Just a question, or do it", attach: "Attach a file",
    splitRight: "In a terminal: split right", splitDown: "In a terminal: split down", paneBack: "In a terminal: previous pane", paneNext: "In a terminal: next pane",
    moveTerminal: "In a terminal: move it, then use the arrow keys", joinPanes: "In a terminal: join panes", toWindow: "In a terminal: move to a new window",
  },
  {
    search: "Cari semuanya", newChat: "Chat baru", findProject: "Cari proyek", nextNeeds: "Chat berikutnya yang menunggu Anda", files: "File dan tool", notes: "Notes",
    reminders: "Reminders", messages: "Messages", thisList: "List ini", working: "Siapa yang sedang bekerja", settings: "Settings", screenshot: "Ambil screenshot",
    openFolder: "Buka folder", byPlace: "Buka proyek menurut urutannya", byTab: "Buka tab file dan tool", chats: "Tampilkan atau lipat chat",
    rail: "Chat ringkas atau lebar", collapse: "Lipat proyek", menu: "Lipat menu di kiri", approval: "Ke persetujuan terbaru",
    answer: "Izinkan atau tolak, di persetujuan itu", message: "Pesan berikutnya atau sebelumnya", newest: "Pesan terbaru", speech: "Jeda atau lanjutkan balasan yang dibacakan", minimize: "Kecilkan chat",
    dictate: "Dikte (tekan sebentar, atau tahan sambil bicara)", conversation: "Mulai atau jeda percakapan", endConversation: "Akhiri percakapan", replies: "Nyalakan atau matikan balasan suara",
    wake: "Panggil manager", box: "Ke kotak pesan", question: "Hanya bertanya, atau kerjakan", attach: "Lampirkan file",
    splitRight: "Di terminal: bagi ke kanan", splitDown: "Di terminal: bagi ke bawah", paneBack: "Di terminal: bagian sebelumnya", paneNext: "Di terminal: bagian berikutnya",
    moveTerminal: "Di terminal: pindah, lalu tombol panah", joinPanes: "Di terminal: gabungkan bagian", toWindow: "Di terminal: pindah ke jendela baru",
  },
);

export const ACTION_IDS = Object.keys(DEFAULTS) as ActionId[];
/** What an action is called in the language of the page. */
export const nameOfAction = (id: ActionId): string => (id === "jobs" ? FLOAT_LABEL.jobs : SAY()[id]);
/** What it is called in English and in Indonesian. */
export const namesOfAction = (id: ActionId): string[] => (id === "jobs" ? [FLOAT_LABEL.jobs] : [SAY("en")[id], SAY("id")[id]]);
/** Draws the component again when any action gets another key. The table is fixed, so the hooks keep their order. */
export function useAllKeys(): void { for (const id of ACTION_IDS) useKeyLabel(id); }

/** A row whose label is read when it is drawn, never at load. */
const item = (label: keyof ReturnType<typeof SAY>, rest: Omit<Shortcut, "what">): Shortcut => ({ get what() { return SAY()[label]; }, ...rest });
/** A row of the key table: its press is the key the action has when the row is drawn. */
const action = (id: Exclude<ActionId, "jobs">, heard: Shortcut["heard"]): Shortcut => item(id, { id, press: (mac) => pressOf(id, mac), heard });

/** A key that arranges terminals (terminal.layout.keys.ts), heard only with the focus in the terminal area. */
const terminal = (label: keyof ReturnType<typeof SAY>, press: Shortcut["press"], is: (k: LayoutKey) => boolean): Shortcut =>
  item(label, { press, heard: (e, mac) => { const k = layoutKey({ ...e, type: "keydown", code: e.code ?? "" }, mac); return !!k && is(k); } });
const ALT_SHIFT = { altKey: true, shiftKey: true };
const bracket = (code: "BracketLeft" | "BracketRight"): Shortcut["press"] => (mac) => pressFor({ code, mod: true, ...(mac ? {} : { shift: true }) }, mac);

const NEW_CHAT = action("newChat", (e) => isNewChatKey(e, false));

/** The ones that help most, most used first. */
export const TOP_SHORTCUTS: readonly Shortcut[] = [
  action("dictate", (e) => hears("dictate", e)),
  action("conversation", (e) => hears("conversation", e)),
  action("endConversation", (e) => hears("endConversation", e)),
  action("replies", (e) => hears("replies", e)),
  action("wake", (e) => hears("wake", e)),
  action("search", isSearchKey),
  NEW_CHAT,
  action("findProject", sidebar("find")),
  action("nextNeeds", sidebar("next-needs")),
  action("files", isFilesKey),
  action("notes", isNotesShortcut),
  action("reminders", (e) => isAltShift(e, "R")),
  { id: "jobs", get what() { return FLOAT_LABEL.jobs; }, press: (mac) => pressOf("jobs", mac), heard: (e) => isAltShift(e, "J") },
  action("messages", (e) => isAltShift(e, "C")),
  item("thisList", { press: plain("?", { shiftKey: true }), heard: (e) => isHelpKey(e, null, false) }),
];

/** The first ones as this window hears them: an app window's New chat is written as ⌘N, unless the user chose a key for it. */
export const topShortcuts = (app: boolean): readonly Shortcut[] =>
  app && !isChanged("newChat") ? TOP_SHORTCUTS.map((s) => (s === NEW_CHAT ? { id: s.id, what: s.what, press: (mac: boolean) => pressFor(APP_NEW_CHAT, mac), heard: (e: Press) => isNewChatKey(e, true) } : s)) : TOP_SHORTCUTS;

/** The other page-wide ones, behind "Show all". Keys of one list or editor are written where they work. */
export const MORE_SHORTCUTS: readonly Shortcut[] = [
  action("working", isWorkingShortcut),
  action("settings", (e) => shellShortcut(e, null) === "settings"),
  action("screenshot", (e, mac) => isScreenshotKey({ ...e, target: null }, mac ? "MacIntel" : "Win32")),
  action("openFolder", (e) => isOpenFolderKey(e, null, false)),
  item("byPlace", { press: (mac) => pressFor({ code: "Digit1", mod: true }, mac), heard: sidebar("jump"), keyText: "1–9" }),
  item("byTab", { press: plain("1", { altKey: true }), heard: (e) => tabForAltKey(e) !== null, keyText: "1–5" }),
  action("chats", sidebar("chats")),
  action("rail", sidebar("rail")),
  action("collapse", sidebar("collapse")),
  action("menu", (e) => shellShortcut(e, null) === "sidebar"),
  action("minimize", (e) => trayKey(e, false)),
  action("speech", isSpeechPauseKey),
  action("approval", isAnswerFocusKey),
  item("answer", { press: plain("y"), heard: (e) => answerKeyOf(e) === "allow", keyText: "Y / N" }),
  item("message", { press: plain("j"), heard: (e) => messageKeyOf(e, null) === "next", keyText: "J / K" }),
  item("newest", { press: plain("g"), heard: (e) => messageKeyOf(e, null) === "newest" }),
  action("box", (e) => hears("box", e)),
  action("question", (e) => hears("question", e)),
  action("attach", (e) => hears("attach", e)),
  terminal("splitRight", (mac) => pressFor({ code: "KeyD", mod: true, ...(mac ? {} : { shift: true }) }, mac), (k) => k.kind === "split" && k.side === "right"),
  terminal("splitDown", (mac) => pressFor({ code: mac ? "KeyD" : "KeyE", mod: true, shift: true }, mac), (k) => k.kind === "split" && k.side === "down"),
  terminal("paneBack", bracket("BracketLeft"), (k) => k.kind === "cycle" && k.by === -1),
  terminal("paneNext", bracket("BracketRight"), (k) => k.kind === "cycle" && k.by === 1),
  terminal("moveTerminal", plain("k", ALT_SHIFT), (k) => k.kind === "move"),
  terminal("joinPanes", plain("x", ALT_SHIFT), (k) => k.kind === "join"),
  // A page that is not secure has no Web Locks, and there the key does nothing (terminal.window.panel.ts).
  ...(globalThis.isSecureContext === false ? [] : [terminal("toWindow", plain("o", ALT_SHIFT), (k) => k.kind === "window")]),
];

/** The keys of a press as the owner reads them: ["⌘", "⇧", "O"] on a Mac, ["Ctrl", "Shift", "O"] elsewhere; none for an empty press. */
export function keysOf(s: Pick<Shortcut, "press" | "keyText">, mac: boolean): string[] {
  const e = s.press(mac);
  if (!e.key) return [];
  const mods = [e.ctrlKey && "Ctrl", e.altKey && (mac ? "⌥" : "Alt"), e.metaKey && "⌘", e.shiftKey && e.key !== "?" && (mac ? "⇧" : "Shift")].filter((x) => x !== false);
  return [...(mac && e.metaKey ? ["⌘", ...mods.filter((m) => m !== "⌘")] : mods), s.keyText ?? e.key.toUpperCase()];
}
