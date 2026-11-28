import type { ManagerRecord } from "../../host/host.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { displayOf } from "./projects.tree.ts";
import type { ToneKey } from "./color.tokens.ts";
import type { Tone } from "./managers.model.ts";

const lastAt = (m: ManagerRecord) => Date.parse(m.lastEventAt ?? m.createdAt) || 0;

/** Pinned managers first, then the most recently active. */
export const sortManagers = (rows: readonly ManagerRecord[]): ManagerRecord[] =>
  [...rows].sort((a, b) => Number(b.pinned) - Number(a.pinned) || lastAt(b) - lastAt(a));

/** Swaps one manager's record into the list (a `status` frame); unknown ids are appended. */
export function withManager(list: ManagersList, m: ManagerRecord): ManagersList {
  const has = list.managers.some((x) => x.id === m.id);
  return { ...list, managers: has ? list.managers.map((x) => (x.id === m.id ? m : x)) : [...list.managers, m] };
}

/** Badge tone → design-token tone. */
export const TONE_KEY: Record<Tone, ToneKey> = { ok: "success", info: "info", warn: "warning", bad: "danger", muted: "neutral" };

/** Project label ("acme/web") and its `~` path for a manager cwd. */
export function projectLabel(cwd: string, home: string | null): { name: string; path: string } {
  const parts = cwd.split("/").filter(Boolean);
  return { name: parts.at(-1) ?? cwd, path: displayOf(cwd, home) };
}

/** Home dir guessed from any cwd under /Users/<u> or /home/<u>; null elsewhere (the path then shows in full). */
export function homeFromCwds(cwds: readonly string[]): string | null {
  for (const c of cwds) {
    const m = /^(\/Users\/[^/]+|\/home\/[^/]+)(?:\/|$)/.exec(c);
    if (m) return m[1]!;
  }
  return null;
}

/** What "Continue here" does for an outside session: a resume only when allowed, otherwise a fork. */
export function continueOf(o: Pick<OutsideSession, "continueOptions">): { how: "resume" | "fork"; label: string } {
  return o.continueOptions[0] === "resume" ? { how: "resume", label: "Continue here" } : { how: "fork", label: "Fork here" };
}

/** Where an outside session runs: held by a process ("In terminal") or only a transcript ("Background"). */
export const outsideWhere = (o: Pick<OutsideSession, "alive" | "agentId">): string =>
  o.alive ? `In terminal${o.agentId ? ` (${o.agentId})` : ""}` : "Background";

/** The cap error text the host sends: `manager cap reached (N). Stop or suspend one: <id|none is idle>`. */
export function parseCap(message: string): { max: number; idleId: string | null } | null {
  const m = /manager cap reached \((\d+)\)\. Stop or suspend one: (\S+)/.exec(message);
  return m ? { max: Number(m[1]), idleId: /^[0-9a-f-]{8,}$/i.test(m[2]!) ? m[2]! : null } : null;
}
