import { ClipboardPaste, Copy, Eraser, Pencil, TextSelect } from "lucide-react";
import type { MenuItem } from "@/components/workspace.context.menu.tsx";
import { copySelection } from "@/lib/selection.actions.ts";
import { words } from "../../lang/lang.ts";

// The entries every terminal has, wherever it is drawn. Apart from terminal.menu.tsx, whose entries need the chat: a terminal's own window has none.

/** What the menu needs of an xterm: its selection and a few actions. */
export type TermLike = { getSelection(): string; selectAll(): void; clear(): void; paste(data: string): void; focus(): void };
export type Say = { tone: "success" | "danger" | "info"; text: string };

export const TEXT_SAY = words(
  { menu: "Terminal", noSelection: "Select text in the terminal first", noPaste: "Could not paste. Press Ctrl/Cmd+V in the terminal.", copied: "Copied", copy: "Copy", paste: "Paste", all: "Select all", clear: "Clear", rename: "Rename terminal…" },
  { menu: "Terminal", noSelection: "Pilih teks di terminal dulu", noPaste: "Tidak bisa menempel. Tekan Ctrl/Cmd+V di terminal.", copied: "Tersalin", copy: "Salin", paste: "Tempel", all: "Pilih semua", clear: "Bersihkan", rename: "Ganti nama terminal…" },
);

export interface TextCtx {
  /** Null while the terminal still loads. */
  term: TermLike | null;
  say: (s: Say) => void;
  clipboard?: Pick<Clipboard, "writeText" | "readText">;
}

/** Copy, off with nothing selected. */
export function copyItem({ term, say, clipboard = navigator.clipboard }: TextCtx): MenuItem {
  const t = TEXT_SAY();
  const sel = term?.getSelection() ?? "";
  return { id: "copy", label: t.copy, icon: <Copy aria-hidden />, disabled: sel ? undefined : t.noSelection, onSelect: () => void copySelection(sel, clipboard).then((r) => say(r.ok ? { tone: "success", text: TEXT_SAY().copied } : { tone: "info", text: r.note })) };
}

/** Paste, Select all and Clear; none while the terminal still loads. */
export function screenItems({ term, say, clipboard = navigator.clipboard }: TextCtx): MenuItem[] {
  if (!term) return [];
  const t = TEXT_SAY();
  const paste = () => {
    const failed = () => say({ tone: "info", text: TEXT_SAY().noPaste });
    if (!clipboard) return failed();
    clipboard.readText().then((text) => { if (text) term.paste(text); term.focus(); }, failed);
  };
  return [
    { id: "paste", label: t.paste, icon: <ClipboardPaste aria-hidden />, onSelect: paste },
    { id: "all", label: t.all, icon: <TextSelect aria-hidden />, onSelect: () => term.selectAll() },
    { id: "clear", label: t.clear, icon: <Eraser aria-hidden />, onSelect: () => term.clear() },
  ];
}

export const renameItem = (rename: () => void): MenuItem => ({ id: "rename", label: TEXT_SAY().rename, icon: <Pencil aria-hidden />, separated: true, onSelect: rename });
