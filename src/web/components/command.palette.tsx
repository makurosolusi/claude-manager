import { useCallback, useEffect, useRef, useState, type Dispatch, type ReactNode } from "react";
import { ShortcutsSheet } from "@/components/shortcuts.sheet.tsx";
import { Toast } from "@/components/toaster.tsx";
import { isSearchKey } from "@/lib/shortcuts.ts";
import type { VerbToast } from "@/lib/palette.verbs.ts";
import { SEARCH_EVENT } from "@/lib/chat.search.client.ts";
import { cn } from "@/lib/cn.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import type { PaletteAction, PaletteState } from "@/lib/palette.state.ts";
import { useFocusFromUrl } from "@/lib/spotlight.ts";
import { words } from "../../lang/lang.ts";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";

// Shown only once the palette opens: downloaded right after first paint (lazy.page.tsx).
const PaletteBody = lazyPage("PaletteBody", () => import("@/components/command.palette.body.tsx").then((m) => m.PaletteBody), { fallback: waiting });

/** Until the body is here: its input, bound to the same query, so nothing typed is lost. */
export function waiting({ state, dispatch }: { state: PaletteState; dispatch: Dispatch<PaletteAction> }, problem: ReactNode) {
  return (
    <div className="flex flex-col">
      <input autoFocus aria-label={SAY().field} value={state.query} onChange={(e) => dispatch({ type: "query", query: e.target.value })} placeholder={SAY().placeholder}
        className="h-12 shrink-0 border-b bg-transparent px-4 text-sm outline-hidden placeholder:text-muted-foreground" />
      {problem ?? <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">{SAY().searching}</p>}
    </div>
  );
}

const FOCUS = "focus-ring";

export const SAY = words(
  {
    search: "Search", showShortcuts: "Show shortcuts", searching: "Searching…",
    nothing: "No matches. Try other words: this looks in projects, chats, tasks, notes, reminders, pages and settings.",
    field: "Search projects, chats, tasks, notes, reminders, files, pages and settings", placeholder: "Search anything: a chat, a task, a note, a page",
    results: "Results", count: (n: number) => `${n} ${n === 1 ? "result" : "results"}`, partial: "Some results could not load.",
    move: "move", open: "open", close: "close",
    groups: {
      Actions: "Actions", Pages: "Pages", Settings: "Settings", Projects: "Projects", Chats: "Chats", Tasks: "Tasks",
      Notes: "Notes", Documents: "Documents", Memory: "Memory", Reminders: "Reminders", Files: "Files", Managers: "Managers", Agents: "Agents", Divisions: "Divisions",
    },
  },
  {
    search: "Cari", showShortcuts: "Tampilkan shortcut", searching: "Mencari…",
    nothing: "Tidak ada yang cocok. Coba kata lain: pencarian ini mencakup proyek, chat, tugas, catatan, pengingat, halaman, dan pengaturan.",
    field: "Cari proyek, chat, tugas, catatan, pengingat, file, halaman, dan pengaturan", placeholder: "Cari apa saja: chat, tugas, catatan, halaman",
    results: "Hasil", count: (n) => `${n} hasil`, partial: "Sebagian hasil tidak bisa dimuat.",
    move: "pindah", open: "buka", close: "tutup",
    groups: {
      Actions: "Aksi", Pages: "Halaman", Settings: "Pengaturan", Projects: "Proyek", Chats: "Chat", Tasks: "Tugas",
      Notes: "Catatan", Documents: "Dokumen", Memory: "Ingatan", Reminders: "Pengingat", Files: "File", Managers: "Manager", Agents: "Agent", Divisions: "Divisi",
    },
  },
);

/** True on Apple platforms, where shortcuts are written with ⌘. */
export const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Top-bar "Search" button: icon only below sm, then the label and the shortcut hint. */
export function SearchButton({ onClick }: { onClick: () => void }) {
  const t = SAY();
  const key = useKeyLabel("search");
  return (
    <button type="button" aria-label={t.search} aria-keyshortcuts={ariaKeys("search")} onClick={onClick} className={cn("inline-flex h-8 items-center gap-2 rounded-md border px-2 text-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:size-11 max-sm:justify-center max-sm:border-0 max-sm:px-0", FOCUS)}>
      <UI_ICON.search aria-hidden className="size-4 shrink-0" />
      <span className="max-sm:hidden">{t.search}</span>
      {key && <kbd className="rounded-sm bg-muted px-1 font-mono text-[11px] max-sm:hidden [@media(pointer:coarse)]:hidden">{key}</kbd>}
    </button>
  );
}

/** Another dialog than the palette's `own` is open and waits for his answer: the search does not open on top of it. */
export const underDialog = (own: Element | null, doc: Pick<Document, "querySelectorAll"> = document): boolean => [...doc.querySelectorAll("dialog[open]")].some((d) => d !== own);

/**
 * ⌘K / Ctrl+K command palette on a native `<dialog>`: the one search box. Pages, settings, managers, agents (by nickname) and divisions in one fuzzy
 * list with projects, chats (title and what was said), tasks, notes, reminders and files.
 * The body mounts only while open, so data loads on open. Mounted once on every page, it also runs the `?focus=` spotlight its rows link to.
 */
export function CommandPalette({ state, dispatch }: { state: PaletteState; dispatch: Dispatch<PaletteAction> }) {
  const ref = useRef<HTMLDialogElement>(null);
  useFocusFromUrl();
  const [toast, setToast] = useState<VerbToast | null>(null);
  const closeToast = useCallback(() => setToast(null), []);
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => {
      if (!isSearchKey(e)) return;
      e.preventDefault();
      if (!underDialog(ref.current)) dispatch({ type: "toggle" });
    };
    const asked = (e: Event) => { dispatch({ type: "open" }); dispatch({ type: "query", query: (e as CustomEvent<string>).detail }); };
    addEventListener("keydown", on);
    addEventListener(SEARCH_EVENT, asked);
    return () => { removeEventListener("keydown", on); removeEventListener(SEARCH_EVENT, asked); };
  }, [dispatch]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (state.open && !d.open) d.showModal();
    else if (!state.open && d.open) d.close();
  }, [state.open]);
  return (
    <>
    <dialog
      ref={ref}
      aria-label={SAY().search}
      onCancel={(e) => { e.preventDefault(); dispatch({ type: "close" }); }}
      onClick={(e) => { if (e.target === e.currentTarget) dispatch({ type: "close" }); }}
      className="m-auto mt-[12dvh] w-[min(36rem,calc(100vw-2rem))] overflow-hidden rounded-lg border bg-background p-0 text-foreground shadow-lg backdrop:bg-black/50"
    >
      {state.open && <PaletteBody state={state} dispatch={dispatch} notify={setToast} />}
    </dialog>
    <ShortcutsSheet mac={isMac()} />
    {toast && <Toast tone={toast.tone} onClose={closeToast}>{toast.text}</Toast>}
    </>
  );
}
