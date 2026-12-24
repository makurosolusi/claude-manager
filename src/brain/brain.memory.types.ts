// Global memory and the unified note view over both brain layers (v2.2.0). Node-free: shared by host, server and web.
import type { BrainRef } from "./brain.types.ts";

export type MemoryScope = "global" | "project";

/** Who wrote a note: the owner, a manager (`manager:<host session or session id>`) or the summarizer model. */
export interface MemorySource {
  project?: string;
  by: "owner" | "summarizer" | `manager:${string}`;
  /** Set on a global note when someone changed its text after it was written. */
  editedAt?: string;
}

/** One note. Project notes are views of project brain items (`id` b<n>); global notes live in `_global.json` (`id` g<n>). */
export interface MemoryItem {
  id: string;
  text: string;
  scope: MemoryScope;
  pinned: boolean;
  createdAt: string;
  source: MemorySource;
  lastUsedAt?: string;
  uses: number;
  /** Project notes only: the brain section the item sits in. */
  section?: string;
  /** Project notes: checked by the owner or a resolved record. */
  ver?: true;
  refs?: BrainRef[];
  /** Calendar days (YYYY-MM-DD) the note holds from and until, both included. */
  since?: string;
  until?: string;
  /** Where it came from: `inbox#<n>`, `T-<n>` or `chat:<session id>/<message id>`. */
  from?: string;
  /** Id of the note that replaced this one. */
  replacedBy?: string;
  /** Replaced global notes: what bringing it back restores (`bringBackGlobal`). */
  beforeReplaced?: { until?: string; made?: string[]; proposal?: MemoryItem };
  /** Candidates only: waits for the owner's click; his words never activate it. */
  byClick?: true;
  /** Set at injection time only: a ref's file changed since the note was written. */
  stale?: true;
  /** Set at injection time only: tasks this pending note names that are no longer open. */
  closed?: string[];
  /** Set at injection time only: overlap with the current task, 0-1. */
  rel?: number;
  /** Set on a search hit that sits in the archive. */
  archived?: true;
  /** Global notes: a piece of a longer note that was split to fit; it ranks below whole notes. */
  part?: true;
  /** Global notes: where the owner pinned it, and wrote the text it has now; only "dashboard" makes it a rule (`isOwnerRule`). Missing = not known. */
  pinnedVia?: ProfileApproval["via"];
  /** Global notes: when the owner last had to repeat this sentence of his; it ranks before the other context notes. */
  repeatedAt?: string;
  /** Global notes: who approved it. Missing = read as legacy (see `approvalOf`). */
  approval?: ProfileApproval;
  /** Candidates only: the owner's words that back the proposal (at most PROFILE_EVIDENCE_MAX characters). */
  evidence?: string;
  /** Candidates only: the global note this one would replace when the owner approves. */
  replaces?: string;
  /** Ids of notes (active or pending) this one may contradict; a flag for the owner, never a block. Also kept on a note that activated from the owner's words. */
  conflicts?: string[];
  /** Expired candidates only: when it left the queue undecided (PROFILE_CANDIDATE_TTL_MS, or dropped from a full queue). */
  expiredAt?: string;
}

/**
 * Who approved a global note, when, and through which channel. `legacy` = written before approval existed and never
 * confirmed. `owner-words` = no click: the note's evidence was found in the owner's own words, at `source` ("inbox#30", "CLAUDE.md").
 */
export interface ProfileApproval {
  by: "owner" | "legacy";
  at: string;
  via: "dashboard" | "telegram" | "cli" | "migration" | "owner-words";
  source?: string;
}

/** Candidates waiting at once; a new one past this drops the oldest to `expired`. */
export const PROFILE_PENDING_MAX = 20;
/** A candidate nobody decided on expires quietly after this. */
export const PROFILE_CANDIDATE_TTL_MS = 14 * 24 * 60 * 60_000;
/** Expired candidates kept for the digest; older ones are forgotten. */
export const PROFILE_EXPIRED_MAX = 50;
/** The weekly digest covers candidates that expired within this window. */
export const PROFILE_DIGEST_MS = 7 * 24 * 60 * 60_000;

/** Expired candidates that left the queue within the last PROFILE_DIGEST_MS. */
export const recentlyExpired = (expired: readonly MemoryItem[] | undefined, now: number): MemoryItem[] =>
  (expired ?? []).filter((c) => !!c.expiredAt && now - Date.parse(c.expiredAt) <= PROFILE_DIGEST_MS);

/** The weekly digest in one line, or null when nothing waits and nothing expired. */
export function digestLine(waiting: number, expired: number): string | null {
  if (!waiting && !expired) return null;
  return `Suggested notes for every project this week: ${expired} expired undecided, ${waiting} waiting. None of them blocks work.`;
}
export const PROFILE_EVIDENCE_MAX = 200;

/** `brain/_global.json`. `candidates` are "Suggested for all projects": shown to the owner, never injected. */
export interface GlobalBrain {
  version: 1;
  seq: number;
  items: MemoryItem[];
  candidates: MemoryItem[];
  /** Notes rolled out at GLOBAL_ITEMS_MAX: searched, never injected. ponytail: never trimmed; its own file once it slows the start hook. */
  archived?: MemoryItem[];
  /** Candidates that left the queue undecided (too old, or the queue was full): shown in the digest, never injected. */
  expired?: MemoryItem[];
}

/** Usage of project notes (`brain/<key>/usage.json`), kept apart so a search never changes brain.md or its etag. */
export type UsageMap = Record<string, { uses: number; lastUsedAt: string }>;

/**
 * Start-of-session budget in characters. Global and project are hard sub-budgets; identity is the manager identity block
 * the hook appends after them, about 400 chars today, and takes what is left of `total`. `device` is the map of other projects.
 */
export const BRAIN_BUDGET = { total: 3600, global: 1000, project: 1600, device: 600 } as const;
export const GLOBAL_ITEMS_MAX = 200;

/** Used/limit per layer, for the UI line "Global 620/1000 · Project 1400/1600" and the doctor check. */
export interface BudgetUse {
  global: { used: number; max: number; archived: number };
  project: { used: number; max: number; archived: number };
  /** Notes whose refs changed, and pairs of notes that contradict (project key given). */
  stale?: number;
  contradictions?: number;
}

export const emptyGlobal = (): GlobalBrain => ({ version: 1, seq: 0, items: [], candidates: [] });
