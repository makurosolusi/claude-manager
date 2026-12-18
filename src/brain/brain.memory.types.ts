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
  /** Set at injection time only: a ref's file changed since the note was written. */
  stale?: true;
  /** Set at injection time only: overlap with the current task, 0-1. */
  rel?: number;
  /** Set on a search hit that sits in the archive. */
  archived?: true;
  /** Global notes: who approved it. Missing = read as legacy (see `approvalOf`). */
  approval?: ProfileApproval;
  /** Candidates only: the owner's words that back the proposal (at most PROFILE_EVIDENCE_MAX characters). */
  evidence?: string;
  /** Candidates only: the global note this one would replace when the owner approves. */
  replaces?: string;
  /** Candidates only: ids of notes (active or pending) this one may contradict; a flag for the owner, never a block. */
  conflicts?: string[];
}

/** Who approved a global note, when, and through which channel. `legacy` = written before approval existed and never confirmed. */
export interface ProfileApproval {
  by: "owner" | "legacy";
  at: string;
  via: "dashboard" | "telegram" | "cli" | "migration";
}

export const PROFILE_PENDING_MAX = 20;
export const PROFILE_EVIDENCE_MAX = 200;

/** `brain/_global.json`. `candidates` are "Suggested for all projects": shown to the owner, never injected. */
export interface GlobalBrain {
  version: 1;
  seq: number;
  items: MemoryItem[];
  candidates: MemoryItem[];
  /** Notes rolled out at GLOBAL_ITEMS_MAX: searched, never injected. ponytail: never trimmed; its own file once it slows the start hook. */
  archived?: MemoryItem[];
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
