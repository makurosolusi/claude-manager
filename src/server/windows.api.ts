import { parseSince } from "../commands/stats.command.ts";
import { closedGaps, openGaps } from "../windows/windows.rules.ts";
import { readWindows } from "../windows/windows.store.ts";
import type { ApiModule } from "./api.routes.ts";
import { maskDeep } from "./privacy.state.ts";

// GET /api/windows?since=7d|24h|date: when no dashboard window was connected. Read-only; agents may read it.

const PATH = "/api/windows";
const MIN_MS = 60_000;

export interface WindowGap { from: string; to: string; minutes: number; kind?: string; unknownMinutes?: number }
export interface WindowsView { gaps: WindowGap[]; open: { from: string; kind?: string }[] }

const iso = (ms: number) => new Date(ms).toISOString();
const minutes = (ms: number) => Math.round(ms / MIN_MS);

export function windowsView(since = 0): WindowsView {
  const state = readWindows();
  if (!state) return { gaps: [], open: [] };
  return {
    gaps: closedGaps(state, since).map((g) => ({
      from: iso(g.from), to: iso(g.to), minutes: minutes(g.to - g.from),
      ...(g.kind ? { kind: g.kind } : {}), ...(g.unknown ? { unknownMinutes: minutes(g.unknown) } : {}),
    })),
    open: openGaps(state).map((g) => ({ from: iso(g.from), ...(g.kind ? { kind: g.kind } : {}) })),
  };
}

export const windowsModule: ApiModule = {
  matches: (p) => p === PATH,
  isWrite: () => false,
  read(_db, url) {
    const since = url.searchParams.get("since");
    let from = 0;
    try {
      if (since) from = Date.parse(parseSince(since));
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
    try {
      return Response.json(maskDeep(windowsView(from)));
    } catch (err) {
      return Response.json({ error: `read connected windows: ${(err as Error).message}` }, { status: 500 });
    }
  },
  write: async () => Response.json({ error: "read-only" }, { status: 405 }),
};
