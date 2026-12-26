// Why a profile is not offered for the Trash in bulk. Pure: the page suggests with it and the server judges again with it.

export const LEFTOVER_DAYS = 3;
const DAY_MS = 24 * 3_600_000;
const DEFAULT_PROFILE = "default";

export interface KeepFacts {
  name: string;
  note: string;
  createdAt: string;
  lastLoginAt: string | null;
  lastUsedAt: string | null;
  heldBy: string | null;
  own: boolean;
  ownerUsed: boolean;
  ownerUsedAt?: string | null;
  ownerTracked?: boolean;
}
export type KeepReason = "default" | "panel" | "in-use" | "login" | "note" | "untracked" | "owner" | "recent";

/** Whole days since it was last used (created, when never used); null for a broken date. */
export function idleDays(p: Pick<KeepFacts, "createdAt" | "lastUsedAt">, now: number): number | null {
  const at = Date.parse(p.lastUsedAt ?? p.createdAt);
  return Number.isNaN(at) ? null : (now - at) / DAY_MS;
}

/** Null when nobody would miss it. An untracked profile may hold a login of the owner that nobody recorded. */
export function keepReason(p: KeepFacts, now: number): KeepReason | null {
  if (p.name === DEFAULT_PROFILE) return "default";
  if (p.own) return "panel";
  if (p.heldBy) return "in-use";
  if (p.lastLoginAt) return "login";
  if (p.note.trim()) return "note";
  if (!p.ownerTracked && !p.ownerUsedAt) return "untracked";
  if (p.ownerUsed) return "owner";
  const idle = idleDays(p, now);
  return idle !== null && idle > LEFTOVER_DAYS ? null : "recent";
}
