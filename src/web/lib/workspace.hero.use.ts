import { useEffect, useState } from "react";
import type { Page, RoleRow } from "../../server/dashboard.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { getJson, rereading } from "./api.client.ts";
import { heldKey, hold, peek } from "./api.store.ts";
import { useRetriedApi } from "./workspace.agent.use.ts";
import { listManagers, whyOf } from "./managers.client.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { listWorkers } from "./workers.client.ts";
import { startOfDay } from "./workspace.hero.ts";

/** How often the hero's live state (who is busy, today's spend) is read again while the page is visible, in ms. */
export const HERO_POLL_MS = 15_000;
/** Most role rows read for today's spend (the roles route's page cap). */
const ROLES_PAGE = 200;

const isBusy = (m: Pick<ManagerRow, "status">) => m.status === "working" || m.status === "starting";

/** Most running chats whose workers are read per poll (the most recently active ones). */
export const BUSY_CHATS_MAX = 5;
/** Workers calls in flight at once. */
export const BUSY_CONCURRENCY = 2;

const recent = (m: Pick<ManagerRow, "lastEventAt" | "createdAt">) => m.lastEventAt ?? m.createdAt ?? "";

/**
 * Agents busy right now: working managers by their agent, and the type of every running worker of the BUSY_CHATS_MAX most
 * recently active running chats (the list's `workers` count comes from heartbeats, which background workers may not send).
 * Failed reads are logged once per call, with their count.
 */
// ponytail: capped per-chat reads, not a host-wide route; add a host `workers.all` verb if busy bots in older chats matter.
export async function busyAgents(d: { list: typeof listManagers; workers: typeof listWorkers; warn?: (msg: string) => void } = { list: listManagers, workers: listWorkers }): Promise<Set<string>> {
  const { managers } = await d.list();
  const out = new Set(managers.filter(isBusy).map((m) => m.agent));
  const running = managers.filter((m) => m.status !== "exited" && m.status !== "suspended").toSorted((a, b) => recent(b).localeCompare(recent(a))).slice(0, BUSY_CHATS_MAX);
  const failed: string[] = [];
  for (let i = 0; i < running.length; i += BUSY_CONCURRENCY) {
    const lists = await Promise.all(running.slice(i, i + BUSY_CONCURRENCY).map((m) => d.workers(m.id).then((r) => r.workers, (e: unknown) => { failed.push(`${m.id}: ${whyOf(e)}`); return []; })));
    for (const w of lists.flat()) if (w.status === "running" || w.status === "stopping") out.add(w.type);
  }
  if (failed.length) (d.warn ?? console.warn)(`workers unavailable for ${failed.length} chat(s): ${failed.join("; ")}`);
  return out;
}

/** `waits`: the teams are those from before a reload, not read again yet: no chat starts with one of them. `busy` is null until read. */
export interface HeroData { snap?: DivisionsResponse; waits: boolean; busy: ReadonlySet<string> | null; roles: RoleRow[] }

/** Who was busy at the last read, held over a page change only: no rule in view.tab.allow.ts lets it outlive a reload. */
const BUSY = "busy";

/** The divisions snapshot, kept over a reload, then who is busy and today's spend per role, polled while the page is visible. */
export function useHeroData(): HeroData {
  const teams = useRetriedApi<DivisionsResponse>("/api/divisions");
  const [busy, setBusy] = useState<ReadonlySet<string> | null>(() => { const kept = peek(heldKey(BUSY))?.data as string[] | undefined; return kept ? new Set(kept) : null; });
  const [roles, setRoles] = useState<RoleRow[]>([]);
  useEffect(() => { if (teams.error) console.warn(`teams unavailable: ${whyOf(teams.error)}`); }, [teams.error]);
  useEffect(() => {
    let alive = true;
    const live = () => Promise.all([
      busyAgents().then((b) => { hold(BUSY, [...b]); if (alive) setBusy(b); }, (e: unknown) => console.warn(`busy bots unavailable: ${whyOf(e)}`)),
      getJson<Page<RoleRow>>("/api/roles", { since: startOfDay(new Date()), page: 1, pageSize: ROLES_PAGE })
        .then((r) => alive && setRoles(r.items), (e: unknown) => console.warn(`today's team spend unavailable: ${whyOf(e)}`)),
    ]);
    if (document.visibilityState === "visible") void live(); // a hidden tab reads on becoming visible (the poll does that)
    const stop = startVisiblePoll(live, HERO_POLL_MS);
    return () => { alive = false; stop(); };
  }, []);
  return { snap: teams.data, waits: rereading(teams), busy, roles };
}
