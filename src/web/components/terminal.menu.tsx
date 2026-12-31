import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardPaste, Columns2, Copy, Eraser, Merge, MessageCircleQuestion, Pencil, Quote, Rows2, TextSelect } from "lucide-react";
import { ContextMenu, type MenuItem } from "@/components/workspace.context.menu.tsx";
import { toComposer } from "@/components/selection.toolbar.tsx";
import { whyOf } from "@/lib/managers.client.ts";
import { askMessage, copySelection } from "@/lib/selection.actions.ts";
import type { Edge } from "@/lib/terminal.layout.ts";
import { sendWorkspaceMessage } from "@/lib/workspace.client.ts";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { words } from "../../lang/lang.ts";

/** What the menu needs of an xterm: its selection and a few actions. */
export type TermLike = { getSelection(): string; selectAll(): void; clear(): void; paste(data: string): void; focus(): void };
export type Say = { tone: "success" | "danger" | "info"; text: string };

export const MENU_SAY = words(
  {
    menu: "Terminal", noSelection: "Select text in the terminal first", noChat: "Open a chat first", noComposer: "Open a chat to mention into it.",
    sent: "Sent to the manager", notSent: (why: string) => `Could not send: ${why}`, noPaste: "Could not paste. Press Ctrl/Cmd+V in the terminal.", copied: "Copied",
    copy: "Copy", paste: "Paste", all: "Select all", clear: "Clear", ask: "Ask manager", mention: "Mention to manager", rename: "Rename terminal…",
    split: "Split terminal", splitRight: "Split right", splitDown: "Split down", left: "Move left", right: "Move right", up: "Move up", down: "Move down", join: "Join panes", noRoom: "Not enough room",
  },
  {
    menu: "Terminal", noSelection: "Pilih teks di terminal dulu", noChat: "Buka chat dulu", noComposer: "Buka chat untuk menyebutnya di sana.",
    sent: "Terkirim ke manager", notSent: (why) => `Tidak bisa dikirim: ${why}`, noPaste: "Tidak bisa menempel. Tekan Ctrl/Cmd+V di terminal.", copied: "Tersalin",
    copy: "Salin", paste: "Tempel", all: "Pilih semua", clear: "Bersihkan", ask: "Tanya manager", mention: "Sebut ke manager", rename: "Ganti nama terminal…",
    split: "Bagi terminal", splitRight: "Bagi ke kanan", splitDown: "Bagi ke bawah", left: "Pindah ke kiri", right: "Pindah ke kanan", up: "Pindah ke atas", down: "Pindah ke bawah", join: "Gabungkan bagian", noRoom: "Ruangnya tidak cukup",
  },
);

/** The keys of terminal.layout.keys.ts as the menu writes them. */
export const layoutHints = (mac: boolean) => {
  const move = mac ? "⌥⇧K" : "Alt+Shift+K";
  return { splitRight: mac ? "⌘D" : "Ctrl+Shift+D", splitDown: mac ? "⌘⇧D" : "Ctrl+Shift+E", left: `${move} ←`, right: `${move} →`, up: `${move} ↑`, down: `${move} ↓`, join: mac ? "⌥⇧X" : "Alt+Shift+X" };
};

/** What this terminal can do with its place. */
export interface Arrange {
  mac: boolean;
  /** There is room for a new part on that side. */
  room: (side: Edge) => boolean;
  split: (side: "right" | "down") => void;
  /** The moves that change something; `room`: whether there is room for it. */
  moves: { side: Edge; room: boolean }[];
  move: (side: Edge) => void;
  /** Only with more than one pane. */
  join?: () => void;
}

interface Ctx {
  /** Null while the terminal still loads. */
  term: TermLike | null;
  chat: string | null;
  say: (s: Say) => void;
  rename: () => void;
  /** Opened on the tab: without the entries that need a selection. */
  tab?: boolean;
  arrange?: Arrange;
  clipboard?: Pick<Clipboard, "writeText" | "readText">;
}

const MOVE_ICONS = { left: ArrowLeft, right: ArrowRight, up: ArrowUp, down: ArrowDown };

/** The two splits, shared by the right-click menu and the strip's split button. */
export function splitItems(a: Arrange): MenuItem[] {
  const t = MENU_SAY();
  const hint = layoutHints(a.mac);
  return [
    { id: "split-right", label: t.splitRight, icon: <Columns2 aria-hidden />, hint: hint.splitRight, disabled: a.room("right") ? undefined : t.noRoom, onSelect: () => a.split("right") },
    { id: "split-down", label: t.splitDown, icon: <Rows2 aria-hidden />, hint: hint.splitDown, disabled: a.room("down") ? undefined : t.noRoom, onSelect: () => a.split("down") },
  ];
}

function arrangeItems(a: Arrange): MenuItem[] {
  const t = MENU_SAY();
  const hint = layoutHints(a.mac);
  const [right, down] = splitItems(a);
  return [
    { ...right!, separated: true },
    down!,
    ...a.moves.map(({ side, room }) => {
      const Icon = MOVE_ICONS[side];
      return { id: `move-${side}`, label: t[side], icon: <Icon aria-hidden />, hint: hint[side], disabled: room ? undefined : t.noRoom, onSelect: () => a.move(side) };
    }),
    ...(a.join ? [{ id: "join", label: t.join, icon: <Merge aria-hidden />, hint: hint.join, onSelect: a.join }] : []),
  ];
}

/** The terminal's right-click entries. Selection ones are off with nothing selected, the manager ones with no open chat. */
export function terminalMenuItems({ term, chat, say, rename, tab = false, arrange, clipboard = navigator.clipboard }: Ctx): MenuItem[] {
  const t = MENU_SAY();
  const sel = term?.getSelection() ?? "";
  const off = sel ? undefined : t.noSelection;
  const ask = () => {
    if (!chat) return;
    sendWorkspaceMessage(chat, askMessage(sel, "")).then(
      () => { say({ tone: "success", text: MENU_SAY().sent }); focusComposer(); },
      (e: unknown) => say({ tone: "danger", text: MENU_SAY().notSent(whyOf(e)) }),
    );
  };
  const mention = () => { if (toComposer(sel)) focusComposer(); else say({ tone: "info", text: MENU_SAY().noComposer }); };
  const paste = (to: TermLike) => {
    const failed = () => say({ tone: "info", text: MENU_SAY().noPaste });
    if (!clipboard) return failed();
    clipboard.readText().then((text) => { if (text) to.paste(text); to.focus(); }, failed);
  };
  const copy: MenuItem = { id: "copy", label: t.copy, icon: <Copy aria-hidden />, disabled: off, onSelect: () => void copySelection(sel, clipboard).then((r) => say(r.ok ? { tone: "success", text: MENU_SAY().copied } : { tone: "info", text: r.note })) };
  const manager: MenuItem[] = [
    { id: "ask", label: t.ask, icon: <MessageCircleQuestion aria-hidden />, separated: true, disabled: off ?? (chat ? undefined : t.noChat), onSelect: ask },
    { id: "mention", label: t.mention, icon: <Quote aria-hidden />, disabled: off ?? (chat ? undefined : t.noChat), onSelect: mention },
  ];
  return [
    ...(tab ? [] : [copy]),
    ...(term ? [
      { id: "paste", label: t.paste, icon: <ClipboardPaste aria-hidden />, onSelect: () => paste(term) },
      { id: "all", label: t.all, icon: <TextSelect aria-hidden />, onSelect: () => term.selectAll() },
      { id: "clear", label: t.clear, icon: <Eraser aria-hidden />, onSelect: () => term.clear() },
    ] : []),
    ...(tab ? [] : manager),
    { id: "rename", label: t.rename, icon: <Pencil aria-hidden />, separated: true, onSelect: rename },
    ...(arrange ? arrangeItems(arrange) : []),
  ];
}

/** The terminal's context menu, open at `at` (null: closed). */
export function TerminalMenu({ at, ctx, onClose }: { at: { x: number; y: number } | null; ctx: Ctx | null; onClose: () => void }) {
  return <ContextMenu at={at} label={MENU_SAY().menu} items={at && ctx ? terminalMenuItems(ctx) : []} onClose={onClose} />;
}
