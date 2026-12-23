import { useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type KeyboardEvent } from "react";
import { Keyboard } from "lucide-react";
import { openShortcuts, ShortcutsSheet } from "@/components/shortcuts.sheet.tsx";
import { Toast } from "@/components/toaster.tsx";
import { isSearchKey } from "@/lib/shortcuts.ts";
import { useSleep } from "@/lib/sleep.live.ts";
import { useVerbLists, verbItems, type VerbToast } from "@/lib/palette.verbs.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { HitLine } from "@/components/chat.hit.line.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { readingText, SEARCH_EVENT } from "@/lib/chat.search.client.ts";
import { usePaletteFound } from "@/lib/palette.found.ts";
import { cn } from "@/lib/cn.ts";
import { colorOf } from "@/lib/divisions.view.ts";
import { NAV_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { paletteActions } from "@/lib/palette.actions.ts";
import { groupItems, mergeItems, usePaletteData, type PaletteAction, type PaletteItem, type PaletteState } from "@/lib/palette.sources.ts";
import { REFOCUS_EVENT } from "@/lib/settings.routes.ts";
import { useFocusFromUrl } from "@/lib/spotlight.ts";

const FOCUS = "focus-ring";

/** True on Apple platforms, where the shortcut is written ⌘K. */
export const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Top-bar "Search" button: icon only below sm, then the label and the shortcut hint. */
export function SearchButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label="Search" aria-keyshortcuts="Control+K Meta+K" onClick={onClick} className={cn("inline-flex h-8 items-center gap-2 rounded-md border px-2 text-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:size-11 max-sm:justify-center max-sm:border-0 max-sm:px-0", FOCUS)}>
      <UI_ICON.search aria-hidden className="size-4 shrink-0" />
      <span className="max-sm:hidden">Search</span>
      <kbd className="rounded-sm border px-1 font-mono text-[11px] max-sm:hidden">{isMac() ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}

/** The row's lead: a bot face, a tinted division tile, or the page/session icon. */
function Lead({ item }: { item: PaletteItem }) {
  if (item.face) return <AgentAvatar role={item.face.name} manager={item.face.manager} icon={item.face.icon} size={24} decorative />;
  const Icon = item.group === "Divisions" ? NAV_ICON.divisions : item.icon ?? UI_ICON.search;
  return (
    <span aria-hidden className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", item.group === "Divisions" ? colorOf(item) : "text-muted-foreground")}>
      <Icon className="size-4" />
    </span>
  );
}

const Kbd = ({ children }: { children: string }) => <kbd className="rounded-sm border bg-muted px-1 font-mono text-[11px]">{children}</kbd>;

/** The way to the shortcuts for who does not know `?` yet. */
const SHORTCUTS_ROW: PaletteItem = { id: "act:shortcuts", group: "Actions", label: "Show shortcuts", href: "", keywords: "keyboard keys help", words: "pintasan bantuan papan ketik", shortcut: "?", icon: Keyboard, run: openShortcuts };

function Body({ state, dispatch, notify }: { state: PaletteState; dispatch: Dispatch<PaletteAction>; notify: (t: VerbToast) => void }) {
  const id = useId();
  const data = usePaletteData(state.query);
  const { managers, team } = data;
  const found = usePaletteFound(state.query, managers, data.sessions);
  const failed = data.failed || found.failed;
  const actions = useMemo(() => [...paletteActions(), SHORTCUTS_ROW], []);
  const lists = useVerbLists(state.query);
  const sleep = useSleep().state;
  const verbs = useMemo(() => verbItems(state.query, { now: new Date(), ...lists, sleep, mac: isMac(), notify }), [state.query, lists, sleep, notify]);
  const items = useMemo(() => mergeItems(state.query, managers, found.items, team, actions, verbs), [state.query, managers, found.items, team, actions, verbs]);
  /** Enter came before the first result: it opens as soon as it is here. */
  const eager = useRef(false);
  useEffect(() => { eager.current = false; }, [state.query]);
  useEffect(() => { if (eager.current && !found.busy) { eager.current = false; go(0); } }, [items, found.busy]);
  const active = Math.min(state.active, items.length - 1);
  const listRef = useRef<HTMLDivElement>(null);
  const optId = (i: number) => `${id}-opt-${i}`;
  useEffect(() => { listRef.current?.querySelector(`[id="${optId(active)}"]`)?.scrollIntoView?.({ block: "nearest" }); }, [active]);
  const go = (i: number) => {
    const it = items[i];
    if (!it) return;
    dispatch({ type: "close" });
    if (it.run) it.run();
    else if (location.hash === it.href) dispatchEvent(new Event(REFOCUS_EVENT)); // same address: no hashchange, so show its ?focus= again
    else location.hash = it.href;
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); dispatch({ type: "move", dir: e.key === "ArrowDown" ? 1 : -1, count: items.length }); }
    else if (e.key === "Enter") { e.preventDefault(); if (items.length) go(active); else eager.current = found.busy; }
  };
  const nothing = found.busy ? "Searching…" : found.reading ? readingText() : "No matches. Try other words: this looks in projects, chats, tasks, notes, reminders, pages and settings.";
  return (
    <div className="flex max-h-[min(32rem,80dvh)] flex-col">
      <input
        autoFocus
        role="combobox"
        aria-label="Search projects, chats, tasks, notes, reminders, files, pages and settings"
        aria-autocomplete="list"
        aria-expanded={items.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={items.length ? optId(active) : undefined}
        value={state.query}
        onChange={(e) => dispatch({ type: "query", query: e.target.value })}
        onKeyDown={onKey}
        placeholder="Search anything: a chat, a task, a note, a page"
        className="h-12 shrink-0 border-b bg-transparent px-4 text-sm outline-hidden placeholder:text-muted-foreground"
      />
      <div ref={listRef} className="overflow-y-auto p-1">
        <div id={`${id}-list`} role="listbox" aria-label="Results">
          {groupItems(items).map(({ group, rows }) => (
            <div key={group} role="group" aria-label={group}>
              <div aria-hidden className="px-3 pt-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{group}</div>
              {rows.map(({ item, index }) => (
                <div
                  key={item.id}
                  id={optId(index)}
                  role="option"
                  aria-selected={index === active}
                  onClick={() => go(index)}
                  className={cn("flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md px-3 text-sm hover:bg-surface-hover", index === active && "bg-surface-hover", item.said && "py-1.5")}
                >
                  <span className="flex min-w-0 items-center gap-2.5"><Lead item={item} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{item.label}</span>
                      {item.said && <span className="line-clamp-2 text-xs text-muted-foreground"><HitLine {...item.said} /></span>}
                    </span>
                  </span>
                  <span className={cn("flex min-w-0 shrink-0 items-center gap-2", item.said && "self-start pt-0.5")}>
                    {item.hint && <span className="max-w-32 min-w-0 truncate text-xs text-muted-foreground sm:max-w-48">{item.hint}</span>}
                    {item.at && <span className="text-xs text-muted-foreground"><RelativeTime iso={item.at} /></span>}
                    {item.shortcut && <kbd aria-hidden className="shrink-0 rounded-sm border bg-muted px-1 font-mono text-[11px] text-muted-foreground max-sm:hidden">{item.shortcut}</kbd>}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <p role="status" className={items.length ? "sr-only" : "px-3 py-6 text-center text-sm text-muted-foreground"}>
          {items.length ? `${items.length} ${items.length === 1 ? "result" : "results"}` : nothing}
          {failed && " Some results could not load."}
        </p>
        {items.length > 0 && (found.reading || failed) && <p aria-hidden className="px-3 py-2 text-xs text-muted-foreground">{found.reading ? readingText() : "Some results could not load."}</p>}
      </div>
      <div aria-hidden className="flex shrink-0 items-center gap-4 border-t px-4 py-2 text-[11px] text-muted-foreground max-sm:hidden">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd> open</span>
        <span className="flex items-center gap-1"><Kbd>esc</Kbd> close</span>
      </div>
    </div>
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
    const words = (e: Event) => { dispatch({ type: "open" }); dispatch({ type: "query", query: (e as CustomEvent<string>).detail }); };
    addEventListener("keydown", on);
    addEventListener(SEARCH_EVENT, words);
    return () => { removeEventListener("keydown", on); removeEventListener(SEARCH_EVENT, words); };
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
      aria-label="Search"
      onCancel={(e) => { e.preventDefault(); dispatch({ type: "close" }); }}
      onClick={(e) => { if (e.target === e.currentTarget) dispatch({ type: "close" }); }}
      className="m-auto mt-[12dvh] w-[min(36rem,calc(100vw-2rem))] overflow-hidden rounded-lg border bg-background p-0 text-foreground shadow-lg backdrop:bg-black/50"
    >
      {state.open && <Body state={state} dispatch={dispatch} notify={setToast} />}
    </dialog>
    <ShortcutsSheet mac={isMac()} />
    {toast && <Toast tone={toast.tone} onClose={closeToast}>{toast.text}</Toast>}
    </>
  );
}
