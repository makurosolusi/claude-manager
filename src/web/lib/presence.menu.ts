import type { WorkerView } from "../../host/workers.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { presenceOf, type Presence } from "./bot.persona.ts";
import { fmtDuration } from "./format.ts";
import { hashHref } from "./hash.route.ts";
import { callNameOf } from "./manager.callname.ts";
import { projectLabel } from "./managers.list.ts";
import { managerStatus } from "./managers.status.ts";
import type { WorkspaceRoot } from "./workspace.client.ts";
import { ownerOf } from "./workspace.sidebar.model.ts";

// What the top-bar "working" menu lists: projects that have work running, their managers (by call name) and each manager's running workers. Pure.

export interface MenuWorker { id: string; role: string; title: string; /** "4m" */ elapsed: string }
export interface MenuManager { id: string; call: string; animal: string | null; /** Opens this manager's chat in Workspace. */ href: string; workers: MenuWorker[] }
export interface MenuProject { key: string; name: string; /** Opens the project's first working chat. */ href: string; managers: MenuManager[] }

const chatHref = (root: string, chat: string) => hashHref("/workspace", { root, chat });

/** A manager's presence where its workers count: an idle turn with workers still running is working, not idle. */
export const livePresence = (m: ManagerRow, now: number): Presence => {
  const p = presenceOf(managerStatus(m, now, m.workers ?? 0).key);
  return p === "idle" && (m.workers ?? 0) > 0 ? "working" : p;
};

/** Whether this manager counts as working (the menu, the pill and the sidebar counts): its turn is running, or it is on and has running workers. A stopped, ended or crashed manager never counts, even while stale worker heartbeats linger. */
export const isRunning = (m: ManagerRow, now: number): boolean => {
  const p = livePresence(m, now);
  return p === "working" || (p !== "offline" && (m.workers ?? 0) > 0);
};

/** Managers that have a worker running (the menu fetches only these managers' worker lists). */
export const withWorkers = (managers: readonly ManagerRow[]): ManagerRow[] => managers.filter((m) => (m.workers ?? 0) > 0);

/** Working managers grouped by project (the deepest known root of their folder, else the folder itself), projects and managers in a stable order. */
export function workingTree(managers: readonly ManagerRow[], workers: Readonly<Record<string, readonly WorkerView[]>>, roots: readonly WorkspaceRoot[], now: number): MenuProject[] {
  const byProject = new Map<string, MenuProject>();
  for (const m of managers) {
    if (!isRunning(m, now)) continue;
    const root = ownerOf(m.cwd, roots);
    const rootId = root?.id ?? m.cwd;
    const mgr: MenuManager = {
      id: m.id, call: callNameOf(m), animal: m.animal ?? null, href: chatHref(rootId, m.id),
      workers: (workers[m.id] ?? []).filter((w) => w.status === "running").map((w) => ({
        id: w.taskId, role: w.type, title: w.description || w.name || w.type, elapsed: fmtDuration(now - Date.parse(w.startedAt)),
      })),
    };
    const p = byProject.get(rootId) ?? { key: rootId, name: root?.name ?? projectLabel(m.cwd, null).name, href: mgr.href, managers: [] };
    p.managers.push(mgr);
    byProject.set(rootId, p);
  }
  const byName = (a: { name: string; key: string }, b: { name: string; key: string }) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  return [...byProject.values()].sort(byName).map((p) => {
    const sorted = p.managers.sort((a, b) => a.call.localeCompare(b.call) || a.id.localeCompare(b.id));
    return { ...p, href: sorted[0]!.href, managers: sorted };
  });
}

/** Alt+Shift+W (⌥⇧W on a Mac) opens the menu: not a browser shortcut, and ⌥⇧N is Notes. The physical key (`code`) counts because Option changes the typed character; `key` covers synthetic events. */
export const isWorkingShortcut = (e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean =>
  e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && (e.code === "KeyW" || (!e.code && e.key.toLowerCase() === "w"));

export const workingShortcutLabel = (mac: boolean): string => (mac ? "⌥⇧W" : "Alt+Shift+W");

/** Marks a button that opens the working menu (the top-bar pill, the Workspace header's compact one). */
export const WORKING_TRIGGER_ATTR = "data-working-trigger";

/** What ⌥⇧W does: clicks the first shown working-menu trigger, so one app-wide listener opens it once on any page. False when none is shown. */
export function openWorkingMenu(doc: Pick<Document, "querySelectorAll">): boolean {
  const shown = [...doc.querySelectorAll<HTMLElement>(`[${WORKING_TRIGGER_ATTR}]`)].find((el) => el.offsetParent !== null);
  shown?.click();
  return !!shown;
}
