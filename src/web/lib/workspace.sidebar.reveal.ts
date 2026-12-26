import { useEffect, useState, useSyncExternalStore } from "react";
import { familyOf, filterCount, NO_FILTERS, type ProjectNode, type SidebarModel } from "./workspace.sidebar.model.ts";
import { chatHome } from "./workspace.sidebar.order.ts";
import { chatsKey, TEMP_OPEN } from "./workspace.sidebar.pane.ts";
import type { SidebarPrefs } from "./workspace.sidebar.use.ts";

// "Show me where this chat lives": a click elsewhere on the page (the People card) asks, the projects pane unfolds what is over the
// chat's row and scrolls to it, once the chat is the open one. Only an asked chat is shown this way: his own folds stay otherwise.

let asked: string | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((fn) => fn());

/** Asks the projects pane to show the row of `chat` when it is open. */
export function askReveal(chat: string): void {
  asked = chat;
  tell();
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => void listeners.delete(fn); };

/** The row a project stands under: itself, or the one its worktree is folded in. */
const parentOf = (m: SidebarModel, home: ProjectNode): ProjectNode =>
  [...m.flat, ...m.temp, ...m.all.filter((n) => n !== home)].find((n) => familyOf(n).some((x) => x.root.id === home.root.id)) ?? home;

/** The tree rows to look for, the best one first: the chat, its project, the project that one is folded in. */
export function rowsOf(m: SidebarModel, chat: string): string[] {
  const home = chatHome(m, chat);
  return home ? [`chat:${chat}`, home.root.id, parentOf(m, home).root.id] : [];
}

/** His choices with everything over the chat's row open; the filters go only when they hide it. The same object for a chat in no project. */
export function revealed(p: SidebarPrefs, m: SidebarModel, chat: string): SidebarPrefs {
  const home = chatHome(m, chat);
  if (!home) return p;
  const top = parentOf(m, home);
  const group = m.groups.find((g) => g.projects.some((x) => x.root.id === top.root.id));
  const temp = top.kind === "temp" || top.kind === "missing";
  const closed = new Set([group ? group.group?.id ?? "" : top.group ?? "", chatsKey(home.root.id, false)]);
  const folded = [...new Set([...p.folded.filter((k) => !closed.has(k)), chatsKey(home.root.id, true), ...(temp ? [TEMP_OPEN] : [])])];
  return { ...p, folded, filters: filterCount(p.filters) && !group && !temp ? NO_FILTERS : p.filters };
}

/** In the projects pane: `open` makes the way to the asked chat free (search, folds, the collapsed pane), then its row scrolls into view. */
export function useReveal(m: SidebarModel, chatId: string | undefined, open: (chat: string) => void): void {
  const want = useSyncExternalStore(subscribe, () => asked, () => null);
  const [ready, setReady] = useState<{ rows: string[] } | null>(null);
  const rows = want && want === chatId ? rowsOf(m, want) : [];
  useEffect(() => {
    if (!want || !rows.length) return;
    asked = null;
    tell();
    open(want);
    setReady({ rows }); // in one go with what `open` changed: the next effect finds the rows drawn
  }, [want, rows.length]);
  useEffect(() => {
    const row = ready?.rows.map((id) => document.querySelector(`[data-projects-tree] [data-tree-id="${CSS.escape(id)}"]`)).find(Boolean);
    row?.scrollIntoView({ block: "nearest" });
  }, [ready]);
}
