import { useEffect, useState } from "react";
import type { Page, RoleRow } from "../../server/dashboard.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { getJson } from "./api.client.ts";
import { listManagers, whyOf } from "./managers.client.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { listWorkers } from "./workers.client.ts";
import { startOfDay } from "./workspace.hero.ts";

/** How often the hero's live state (who is busy, today's spend) is read again while the page is visible, in ms. */
export const HERO_POLL_MS = 15_000;
/** Most role rows read for today's spend (the roles route's page cap). */
const ROLES_PAGE = 200;

const isBusy = (m: Pick<ManagerRow, "status">) => m.status === "working" || m.status === "starting";

/** Agents busy right now in any chat: working managers by their agent, and the type of every running worker. */
export async function busyAgents(d: { list: typeof listManagers; workers: typeof listWorkers } = { list: listManagers, workers: listWorkers }): Promise<Set<string>> {
  const { managers } = await d.list();
  const out = new Set(managers.filter(isBusy).map((m) => m.agent));
  // Every running chat is asked: the list's `workers` count comes from heartbeats, which a chat's background workers may not send.
  // ponytail: one workers call per running chat; fine for a handful of chats, a host-wide workers route if it grows.
  const lists = await Promise.all(managers.filter((m) => m.status !== "exited" && m.status !== "suspended").map((m) => d.workers(m.id).then((r) => r.workers, (e: unknown) => {
    console.warn(`workers of chat ${m.id} unavailable: ${whyOf(e)}`);
    return [];
  })));
  for (const w of lists.flat()) if (w.status === "running" || w.status === "stopping") out.add(w.type);
  return out;
}

export interface HeroData { snap?: DivisionsResponse; busy: ReadonlySet<string>; roles: RoleRow[] }

/** The divisions snapshot once, then who is busy and today's spend per role, polled while the page is visible. */
export function useHeroData(): HeroData {
  const [snap, setSnap] = useState<DivisionsResponse>();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [roles, setRoles] = useState<RoleRow[]>([]);
  useEffect(() => {
    let alive = true;
    getJson<DivisionsResponse>("/api/divisions").then((d) => alive && setSnap(d), (e: unknown) => console.warn(`teams unavailable: ${whyOf(e)}`));
    const live = () => Promise.all([
      busyAgents().then((b) => alive && setBusy(b), (e: unknown) => console.warn(`busy bots unavailable: ${whyOf(e)}`)),
      getJson<Page<RoleRow>>("/api/roles", { since: startOfDay(new Date()), page: 1, pageSize: ROLES_PAGE })
        .then((r) => alive && setRoles(r.items), (e: unknown) => console.warn(`today's team spend unavailable: ${whyOf(e)}`)),
    ]);
    void live();
    const stop = startVisiblePoll(live, HERO_POLL_MS);
    return () => { alive = false; stop(); };
  }, []);
  return { snap, busy, roles };
}
