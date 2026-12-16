/** What the admin API sends (see feedback-server/README.md). Times are epoch milliseconds. */
export const STATUSES = ["new", "claimed", "done", "spam"] as const;
export const KINDS = ["bug", "idea", "question"] as const;
export type SortKey = "createdAt" | "updatedAt" | "count";

export interface Item {
  id: number; kind: string; title: string; status: string; project: string; machine: string; cmVersion: string; os: string; count: number; labels: string[];
  note: string | null; claimedBy: string | null; claimedAt: number | null; trashedAt: number | null; createdAt: number; updatedAt: number;
  body?: string; device?: string; fingerprint?: string; clientId?: string | null;
}
export interface ItemList { items: Item[]; nextCursor: string | null }

/** The filter the list, clean-up and export share. Empty strings mean "not set". */
export interface Filter { q: string; status: string; kind: string; project: string; machine: string; label: string; olderThanDays: string }
export const EMPTY_FILTER: Filter = { q: "", status: "", kind: "", project: "", machine: "", label: "", olderThanDays: "" };

export interface ListQuery { filter: Filter; sort: SortKey; order: "asc" | "desc"; cursor?: string | null; limit?: number }

export type IntakeState = "open" | "paused" | "stopped";
export interface Intake { state: IntakeState; projects: string[]; message: string }
export interface Block { kind: "sender" | "ip" | "project"; value: string; note: string; hits: number; lastHitAt: number | null; createdAt: number }
export interface TokenInfo { id: number; name: string; projects: string[]; createdAt: number; lastUsedAt: number | null; revokedAt: number | null }
export interface CleanPreview { dryRun: true; count: number; samples: Item[] }
export interface ImportResult { added: number; skipped: number; invalid: number }
