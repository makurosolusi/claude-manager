import { AppWindow, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Columns2, Merge, MessageCircleQuestion, PanelRightClose, Quote, Rows2, SquareArrowOutUpRight } from "lucide-react";
import { ContextMenu, type MenuItem } from "@/components/workspace.context.menu.tsx";
import { toComposer } from "@/components/selection.toolbar.tsx";
import { copyItem, renameItem, screenItems, TEXT_SAY, type Say, type TextCtx } from "@/components/terminal.menu.text.tsx";
import { whyOf } from "@/lib/managers.client.ts";
import { askMessage } from "@/lib/selection.actions.ts";
import type { Edge } from "@/lib/terminal.layout.ts";
import { sendWorkspaceMessage } from "@/lib/workspace.client.ts";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { words } from "../../lang/lang.ts";

export type { Say };

export const MENU_SAY = words(
  {
    noChat: "Open a chat first", noComposer: "Open a chat to mention into it.",
    sent: "Sent to the manager", notSent: (why: string) => `Could not send: ${why}`, ask: "Ask manager", mention: "Mention to manager",
    split: "Split terminal", splitRight: "Split right", splitDown: "Split down", left: "Move left", right: "Move right", up: "Move up", down: "Move down", join: "Join panes", noRoom: "Not enough room",
    toWindow: "Move to a new window", away: "In another window", showWindow: "Show the window", bringBack: "Bring it back",
  },
  {
    noChat: "Buka chat dulu", noComposer: "Buka chat untuk menyebutnya di sana.",
    sent: "Terkirim ke manager", notSent: (why) => `Tidak bisa dikirim: ${why}`, ask: "Tanya manager", mention: "Sebut ke manager",
    split: "Bagi terminal", splitRight: "Bagi ke kanan", splitDown: "Bagi ke bawah", left: "Pindah ke kiri", right: "Pindah ke kanan", up: "Pindah ke atas", down: "Pindah ke bawah", join: "Gabungkan bagian", noRoom: "Ruangnya tidak cukup",
    toWindow: "Pindah ke jendela baru", away: "Ada di jendela lain", showWindow: "Tampilkan jendelanya", bringBack: "Kembalikan ke sini",
  },
);

/** The keys of terminal.layout.keys.ts as the menu writes them. */
export const layoutHints = (mac: boolean) => {
  const move = mac ? "⌥⇧K" : "Alt+Shift+K";
  return { splitRight: mac ? "⌘D" : "Ctrl+Shift+D", splitDown: mac ? "⌘⇧D" : "Ctrl+Shift+E", left: `${move} ←`, right: `${move} →`, up: `${move} ↑`, down: `${move} ↓`, join: mac ? "⌥⇧X" : "Alt+Shift+X", window: mac ? "⌥⇧O" : "Alt+Shift+O" };
};

/** What can be done with a terminal's own browser window. */
export interface Windowed {
  /** It is in one now. */
  away: boolean;
  /** This tab opened that window, so it can bring it to the front. */
  canShow: boolean;
  open: () => void;
  show: () => void;
  back: () => void;
}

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
  /** Only where a terminal can have a window of its own. */
  window?: Windowed;
}

interface Ctx extends TextCtx {
  chat: string | null;
  rename: () => void;
  /** Opened on the tab: without the entries that need a selection. */
  tab?: boolean;
  arrange?: Arrange;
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

function windowItems(w: Windowed, hint: string): MenuItem[] {
  const t = MENU_SAY();
  if (!w.away) return [{ id: "window", label: t.toWindow, icon: <SquareArrowOutUpRight aria-hidden />, hint, onSelect: w.open }];
  return [
    ...(w.canShow ? [{ id: "window-show", label: t.showWindow, icon: <AppWindow aria-hidden />, hint, onSelect: w.show }] : []),
    { id: "window-back", label: t.bringBack, icon: <PanelRightClose aria-hidden />, hint: w.canShow ? undefined : hint, onSelect: w.back }, // the key does this then
  ];
}

function arrangeItems(a: Arrange): MenuItem[] {
  const t = MENU_SAY();
  const hint = layoutHints(a.mac);
  const [right, down] = splitItems(a);
  return [
    ...(a.window ? windowItems(a.window, hint.window) : []),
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
export function terminalMenuItems({ term, chat, say, rename, tab = false, arrange, clipboard }: Ctx): MenuItem[] {
  const t = MENU_SAY();
  const sel = term?.getSelection() ?? "";
  const off = sel ? undefined : TEXT_SAY().noSelection;
  const ask = () => {
    if (!chat) return;
    sendWorkspaceMessage(chat, askMessage(sel, "")).then(
      () => { say({ tone: "success", text: MENU_SAY().sent }); focusComposer(); },
      (e: unknown) => say({ tone: "danger", text: MENU_SAY().notSent(whyOf(e)) }),
    );
  };
  const mention = () => { if (toComposer(sel)) focusComposer(); else say({ tone: "info", text: MENU_SAY().noComposer }); };
  const manager: MenuItem[] = [
    { id: "ask", label: t.ask, icon: <MessageCircleQuestion aria-hidden />, separated: true, disabled: off ?? (chat ? undefined : t.noChat), onSelect: ask },
    { id: "mention", label: t.mention, icon: <Quote aria-hidden />, disabled: off ?? (chat ? undefined : t.noChat), onSelect: mention },
  ];
  return [
    ...(tab ? [] : [copyItem({ term, say, clipboard })]),
    ...screenItems({ term, say, clipboard }),
    ...(tab ? [] : manager),
    renameItem(rename),
    ...(arrange ? arrangeItems(arrange) : []),
  ];
}

/** The terminal's context menu, open at `at` (null: closed). */
export function TerminalMenu({ at, ctx, onClose }: { at: { x: number; y: number } | null; ctx: Ctx | null; onClose: () => void }) {
  return <ContextMenu at={at} label={TEXT_SAY().menu} items={at && ctx ? terminalMenuItems(ctx) : []} onClose={onClose} />;
}
