// Project brain types (PLAN/10 §7.4), shared by host, server and web. Node-free on purpose.

/** Fixed H2 sections, in file order (§7.4 "Content"). */
export const BRAIN_SECTIONS = ["goal", "state", "decisions", "roadmap", "tasks", "conventions", "donts", "risks"] as const;
export type BrainSectionId = (typeof BRAIN_SECTIONS)[number];

/** Section headings as written in brain.md. */
export const BRAIN_TITLES: Record<BrainSectionId, string> = {
  goal: "Goal",
  state: "Current state",
  decisions: "Decisions",
  roadmap: "Roadmap / next steps",
  tasks: "Open tasks",
  conventions: "Conventions",
  donts: "Don'ts",
  risks: "Risks",
};

/** Who wrote an item: the owner, the summarizer model, or a manager's BRAIN-UPDATE block. */
export type BrainItemSrc = "owner" | "model" | "update";

/** What a note rests on: a file path (`h` = git blob hash prefix when the note was written) or `commit:<sha>` (`h` empty). */
export interface BrainRef {
  p: string;
  h: string;
}

/** One bullet. `at` is an ISO time; `session` is the writer's session id (first 8 chars), when known. */
export interface BrainItem {
  id: string;
  text: string;
  src: BrainItemSrc;
  at: string;
  session?: string;
  pinned?: boolean;
  /** Role or model that wrote it (`role:coder`), beyond the session. */
  by?: string;
  /** Checked: written by the owner or from a resolved record. A note without it is injected as unverified. */
  ver?: boolean;
  refs?: BrainRef[];
  /** Id of the first piece of the note this item was split from: a continuation, never a task card on its own. */
  cont?: string;
  /** Calendar days (YYYY-MM-DD) the note holds from and until, both included. */
  since?: string;
  until?: string;
  /** Where it came from: `inbox#<n>`, `T-<n>` or `chat:<session id>/<message id>`. */
  from?: string;
}

/** A note rolled out of `section`. `replacedBy` is set when another note replaced it; only this archived copy has it. */
export type ArchivedItem = BrainItem & { section: BrainSectionId; replacedBy?: string };

export const isDay = (s: unknown): boolean => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const at = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(s);
};

export const isNoteFrom = (s: unknown): boolean => typeof s === "string" && /^(inbox#\d+|T-\d+|chat:[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64})$/.test(s);

/** Whether a note still holds on `today` (YYYY-MM-DD): not replaced and not past its `until`. */
export const isValid = (note: { until?: string; replacedBy?: string }, today: string): boolean => !note.replacedBy && !(note.until && note.until < today);

export type BrainSections = Record<BrainSectionId, BrainItem[]>;

/** The whole brain. `seq` feeds new item ids (`b<seq>`), so a removed id is never reused. */
export interface Brain {
  seq: number;
  sections: BrainSections;
}

/**
 * One change. `add`/`update`/`remove`/`done` come from models and owners; `pin` and `restore` are owner-only
 * (`restore` puts an exact item back at `index`, replacing one with the same id: it is how inverses undo).
 * `replace` archives note `id` as replaced by the current note `by` of the same project.
 * `why` on a decision `add` is appended as ": why <why>". `section` on id ops is optional and only checked when given.
 */
export type BrainOp =
  | { op: "add"; section: BrainSectionId; text: string; why?: string; /** Owner only. */ pinned?: boolean; /** Summarizer: suggest it for every project. */ global?: boolean; by?: string; refs?: BrainRef[]; /** Honored for the owner, or with a resolved record id in `rid`. */ ver?: boolean; rid?: string; since?: string; until?: string; from?: string }
  | { op: "replace"; id: string; by: string; section?: BrainSectionId }
  | { op: "update"; id: string; text: string; section?: BrainSectionId }
  | { op: "remove"; id: string; section?: BrainSectionId }
  | { op: "done"; id: string; section?: BrainSectionId }
  | { op: "pin"; id: string; pinned: boolean; section?: BrainSectionId }
  | { op: "restore"; section: BrainSectionId; item: BrainItem; index: number; /** Undo of a `replace`: undoing this restore replaces the note again. */ replacedBy?: string };

export interface BrainOpRejection {
  op: BrainOp;
  reason: string;
}

export interface ApplyOpsOptions {
  source: BrainItemSrc;
  session?: string;
  /** ISO time stamped on new and changed items. */
  now: string;
}

export interface ApplyOpsResult {
  brain: Brain;
  applied: BrainOp[];
  rejected: BrainOpRejection[];
  /** Applying these as source `owner` undoes `applied` (newest change first). */
  inverse: BrainOp[];
  /** Notes that went to the archive to make room; recorded in history, where `archivedIn` finds them. */
  rolled: ArchivedItem[];
}

/** Who caused a history line (§7.4 step 4). */
export type BrainHistorySource = "checkpoint" | "brain-update" | "owner" | "restore";

/** One `history.jsonl` line. */
export interface BrainHistoryLine {
  ts: string;
  source: BrainHistorySource;
  session?: string;
  trigger?: string;
  ops: BrainOp[];
  inverse?: BrainOp[];
  rolled?: (BrainItem & { section?: BrainSectionId })[];
  /** For `restore`: the `ts` of the line it undid. */
  undoes?: string;
  model?: string;
  cost_usd?: number;
  /** For a skipped checkpoint. */
  skipped?: string;
}

/** `meta.json`. */
export interface BrainMeta {
  version: 1;
  /** Project directory the brain belongs to, for listings. */
  cwd?: string;
  /** Transcript entries already summarized, per session id. */
  offsets: Record<string, number>;
  injected?: { etag: string; at: string };
  lastCheckpointAt?: string;
  /** `session`: whose activity is not saved (absent in older files); `at`: when the trouble began. */
  /** `transcriptPath` reaches that session after /clear; it stays on this machine, never in what a page reads. */
  failure?: { at: string; cause: string; session?: string; transcriptPath?: string };
  /** `weekStart` is the Monday (UTC, YYYY-MM-DD) of the week `usd` covers. */
  costWeek: { weekStart: string; usd: number };
}

/** A brain as the API and dashboard see it. `updatedAt` is null while no brain.md exists. */
export interface BrainView extends Brain {
  key: string;
  cwd?: string;
  etag: string;
  updatedAt: string | null;
  meta: BrainMeta;
}

/** One row of `listBrains()`. */
export interface BrainListRow {
  key: string;
  cwd?: string;
  updatedAt: string;
  counts: Record<BrainSectionId, number>;
  /** Set by the API (`describeRow`): readable name (last two path segments), the real path, and whether its folder is gone. */
  name?: string;
  path?: string;
  missing?: true;
  /** Claude Code auto memory holds a copy of this brain. */
  mirrored?: true;
  /** Worker worktree brains folded under this project (`foldWorktrees`). */
  worktrees?: BrainListRow[];
}

/** One hit of a search across every brain; `key` is "_global" for a global note. */
export interface BrainSearchHit {
  key: string;
  id: string;
  text: string;
  section?: BrainSectionId;
}

/** Caps (§7.4 "Content"). */
export const BRAIN_CAPS = {
  opsPerCall: 20,
  itemChars: 300,
  fileBytes: 16 * 1024,
  tasks: 30,
  decisions: 50,
  other: 15,
} as const;

export const sectionCap = (s: BrainSectionId): number =>
  s === "tasks" ? BRAIN_CAPS.tasks : s === "decisions" ? BRAIN_CAPS.decisions : BRAIN_CAPS.other;

export const emptySections = (): BrainSections =>
  Object.fromEntries(BRAIN_SECTIONS.map((s) => [s, []])) as unknown as BrainSections;

export const emptyBrain = (): Brain => ({ seq: 0, sections: emptySections() });
