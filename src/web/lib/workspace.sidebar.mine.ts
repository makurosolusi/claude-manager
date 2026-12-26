import { rememberedManagers } from "./managers.list.shared.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { buildSidebar, NO_FILTERS, type SidebarModel } from "./workspace.sidebar.model.ts";
import { useProjectFacts, useSidebarDoc, useSidebarPrefs } from "./workspace.sidebar.use.ts";
import { chatTitle, useRoots } from "./workspace.use.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

/** The project list as the projects pane builds it, without his search and filters, for a part of the page that names the same chats; `rows`: the chats behind it. */
export function useSidebarModel(now: number): { model: SidebarModel; rows: readonly ManagerRow[] } {
  const live = useManagerRows() ?? [];
  const { roots = [] } = useRoots();
  const { doc } = useSidebarDoc();
  const facts = useProjectFacts();
  const [prefs] = useSidebarPrefs();
  const list = rememberedManagers();
  // A status frame names the folder as the chat was started; the list writes it the way the projects do.
  const folder = new Map(list?.managers.map((m) => [m.id, m.cwd]));
  const rows = live.map((m) => ({ ...m, cwd: folder.get(m.id) ?? m.cwd }));
  const model = buildSidebar({
    roots, doc, managers: rows, terminal: list?.others, titleOf: chatTitle, git: facts.git, cost: facts.cost, lastActive: facts.lastActive, known: facts.known,
    sort: prefs.sort, filters: NO_FILTERS, query: "", now,
  });
  return { model, rows };
}
