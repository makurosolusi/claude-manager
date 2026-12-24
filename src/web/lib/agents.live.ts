import { useEffect, useMemo, useState } from "react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { listWorkers } from "@/lib/workers.client.ts";
import { botName, managerPersona, presenceOf, type Presence } from "./bot.persona.ts";
import { isRunning } from "./divisions.view.ts";
import { fmtProject } from "./format.ts";
import { managerStatus } from "./managers.status.ts";
import { words } from "../../lang/lang.ts";

// Who is busy right now, by agent name: the running managers themselves and the workers they launched. UI only.

/** What one bot is doing now, and for whom. */
export interface LiveBot {
  presence: Presence;
  /** Agent the manager runs as (`manager`, `frontend-manager`); the bot itself when it is a manager. */
  manager: string;
  managerId: string;
  /** Short project of the manager ("proj/shop-web"). */
  project: string;
  /** The worker's task line, when it is a worker. */
  task?: string;
}

/** Stronger presence wins when a bot shows up twice (two managers, or a manager that also works). */
const RANK: Record<Presence, number> = { working: 3, waiting: 2, idle: 1, offline: 0 };
const ACTIVE = new Set(["running", "stopping"]);

/** Live state per agent: each running manager by its agent, each running worker by its type; the busiest entry wins. */
export function liveByAgent(managers: readonly ManagerRow[], workers: Readonly<Record<string, readonly WorkerView[]>>, now: number): Map<string, LiveBot> {
  const out = new Map<string, LiveBot>();
  const put = (name: string, bot: LiveBot) => { if (RANK[bot.presence] > RANK[out.get(name)?.presence ?? "offline"] || !out.has(name)) out.set(name, bot); };
  for (const m of managers.filter(isRunning)) {
    const base = { manager: m.agent, managerId: m.id, project: fmtProject(m.cwd) };
    put(m.agent, { ...base, presence: presenceOf(managerStatus(m, now, m.workers ?? 0).key) });
    // A cached list outlives its workers: trust it only while the heartbeat count says some still run.
    if ((m.workers ?? 0) > 0) for (const w of workers[m.id] ?? []) if (ACTIVE.has(w.status)) put(w.type, { ...base, presence: "working", ...(w.description ? { task: w.description } : {}) });
  }
  return out;
}

/** The bots working for one manager right now, from its own worker list (a bot busy in two chats is named in both). */
export function workingFor(managers: readonly ManagerRow[], workers: Readonly<Record<string, readonly WorkerView[]>>, managerId: string): string[] {
  const m = managers.find((x) => x.id === managerId);
  // Same trust rule as liveByAgent: a cached list counts only while the heartbeat count says workers still run.
  if (!m || !isRunning(m) || (m.workers ?? 0) === 0) return [];
  return [...new Set((workers[managerId] ?? []).filter((w) => ACTIVE.has(w.status)).map((w) => w.type))];
}

const SAY = words(
  {
    working: "Working", needs: "Needs you", idle: "Idle", on: (state: string, project: string) => `${state} on ${project}`,
    workingFor: (who: string, project: string) => `Working for ${who} on ${project}`,
  },
  {
    working: "Bekerja", needs: "Menunggu Anda", idle: "Menganggur", on: (state, project) => `${state} di ${project}`,
    workingFor: (who, project) => `Bekerja untuk ${who} di ${project}`,
  },
);

/** "Working for Max on proj/shop-web", "Idle on proj/shop-web" (a manager), or null when the bot is not live. */
export function liveLine(name: string, live: LiveBot | undefined): string | null {
  if (!live || live.presence === "offline") return null;
  const t = SAY();
  if (live.manager === name) return t.on(live.presence === "working" ? t.working : live.presence === "waiting" ? t.needs : t.idle, live.project);
  const who = live.manager.endsWith("manager") ? managerPersona(live.manager).nickname : botName(live.manager);
  return t.workingFor(who, live.project);
}

/**
 * Live bots from the managers list: worker lists are fetched only for running managers that report running workers (the list's
 * heartbeat count), so an idle host costs no extra request. Refetches when that count or a status changes.
 */
export function useLiveBots(managers: readonly ManagerRow[] | null | undefined): Map<string, LiveBot> {
  const workers = useLiveWorkers(managers);
  return useMemo(() => liveByAgent(managers ?? [], workers, Date.now()), [managers, workers]);
}

/** Fetches each manager's worker list into `onList`; a failure is one warning and leaves that list as it was. */
export function fetchLiveWorkers(ids: readonly string[], onList: (id: string, list: WorkerView[]) => void, fetchList: typeof listWorkers = listWorkers): Promise<void[]> {
  return Promise.all(ids.map((id) => fetchList(id).then(({ workers }) => onList(id, workers),
    (e: unknown) => console.warn(`live workers of manager ${id} unavailable: ${e instanceof Error ? e.message : String(e)}`))));
}

/**
 * The worker lists behind `useLiveBots`, by manager id. Its own requests, not `refreshWorkers`: that one's newest-request guard is
 * per manager and shared, so a list fetched here would drop the chat page's own response for the same chat.
 */
export function useLiveWorkers(managers: readonly ManagerRow[] | null | undefined, fetchList: typeof listWorkers = listWorkers): Record<string, WorkerView[]> {
  const [workers, setWorkers] = useState<Record<string, WorkerView[]>>({});
  const busy = (managers ?? []).filter((m) => isRunning(m) && (m.workers ?? 0) > 0);
  const key = busy.map((m) => `${m.id}:${m.workers}:${m.status}`).join(",");
  useEffect(() => {
    let live = true; // a newer key's effect supersedes this one's late responses
    // ponytail: one request per busy manager; the host caps managers at a handful, add a batch endpoint if that grows.
    fetchLiveWorkers(busy.map((m) => m.id), (id, list) => { if (live) setWorkers((w) => ({ ...w, [id]: list })); }, fetchList);
    return () => { live = false; };
  }, [key]);
  return workers;
}
