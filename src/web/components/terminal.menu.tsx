import { ClipboardPaste, Copy, Eraser, MessageCircleQuestion, Pencil, Quote, TextSelect } from "lucide-react";
import { ContextMenu, type MenuItem } from "@/components/workspace.context.menu.tsx";
import { toComposer } from "@/components/selection.toolbar.tsx";
import { whyOf } from "@/lib/managers.client.ts";
import { askMessage, copySelection } from "@/lib/selection.actions.ts";
import { sendWorkspaceMessage } from "@/lib/workspace.client.ts";
import { focusComposer } from "@/components/workspace.composer.tsx";

/** What the menu needs of an xterm: its selection and a few actions. */
export type TermLike = { getSelection(): string; selectAll(): void; clear(): void; paste(data: string): void; focus(): void };
export type Say = { tone: "success" | "danger" | "info"; text: string };

export const NO_SELECTION = "Select text in the terminal first";
export const NO_CHAT = "Open a chat first";
const NO_COMPOSER = "Open a chat to mention into it.";

interface Ctx { term: TermLike; chat: string | null; say: (s: Say) => void; rename: () => void; clipboard?: Pick<Clipboard, "writeText" | "readText"> }

/** The terminal's right-click entries. Selection ones are off with nothing selected, the manager ones with no open chat. */
export function terminalMenuItems({ term, chat, say, rename, clipboard = navigator.clipboard }: Ctx): MenuItem[] {
  const sel = term.getSelection();
  const off = sel ? undefined : NO_SELECTION;
  const ask = () => {
    if (!chat) return;
    sendWorkspaceMessage(chat, askMessage(sel, "")).then(
      () => { say({ tone: "success", text: "Sent to the manager" }); focusComposer(); },
      (e: unknown) => say({ tone: "danger", text: `Could not send: ${whyOf(e)}` }),
    );
  };
  const mention = () => { if (toComposer(sel)) focusComposer(); else say({ tone: "info", text: NO_COMPOSER }); };
  const paste = () => {
    if (!clipboard) return say({ tone: "info", text: "Could not paste. Press Ctrl/Cmd+V in the terminal." });
    clipboard.readText().then((t) => { if (t) term.paste(t); term.focus(); }, () => say({ tone: "info", text: "Could not paste. Press Ctrl/Cmd+V in the terminal." }));
  };
  return [
    { id: "copy", label: "Copy", icon: <Copy aria-hidden />, disabled: off, onSelect: () => void copySelection(sel, clipboard).then((r) => say(r.ok ? { tone: "success", text: "Copied" } : { tone: "info", text: r.note })) },
    { id: "paste", label: "Paste", icon: <ClipboardPaste aria-hidden />, onSelect: paste },
    { id: "all", label: "Select all", icon: <TextSelect aria-hidden />, onSelect: () => term.selectAll() },
    { id: "clear", label: "Clear", icon: <Eraser aria-hidden />, onSelect: () => term.clear() },
    { id: "ask", label: "Ask manager", icon: <MessageCircleQuestion aria-hidden />, separated: true, disabled: off ?? (chat ? undefined : NO_CHAT), onSelect: ask },
    { id: "mention", label: "Mention to manager", icon: <Quote aria-hidden />, disabled: off ?? (chat ? undefined : NO_CHAT), onSelect: mention },
    { id: "rename", label: "Rename terminal…", icon: <Pencil aria-hidden />, separated: true, onSelect: rename },
  ];
}

/** The terminal's context menu, open at `at` (null: closed). */
export function TerminalMenu({ at, ctx, onClose }: { at: { x: number; y: number } | null; ctx: Ctx | null; onClose: () => void }) {
  return <ContextMenu at={at} label="Terminal" items={at && ctx ? terminalMenuItems(ctx) : []} onClose={onClose} />;
}
