// Shapes shared by verification (claims vs the worker's own transcript), the alert queue and supervision. Types and
// constants only, no node imports, so the host, the hooks and the web can all import it.

/** Does the worker's own transcript back a claim? `untraced` = no trace either way, `contradicted` = the trace says otherwise. */
export type Verdict = "verified" | "untraced" | "contradicted";

/** One command a worker ran, with its exit code and (for a test run) the parsed counts. `seq` orders it among the worker's tool calls. */
export interface Evidence {
  toolUseId: string;
  cmd: string;
  exit: number | null;
  seq: number;
  tests?: { runner: "bun" | "jest" | "vitest" | "pytest" | "go"; pass: number; fail: number; skip?: number };
}

/** What a report claims. The `command` kind is cut (critic item 23). */
export interface Claim {
  kind: "tests" | "build" | "typecheck" | "lint" | "fixed" | "commit";
  text: string;
  ref?: string;
}

export interface ClaimCheck {
  claim: Claim;
  verdict: Verdict;
  evidence?: Evidence;
  why?: string;
}

export type ReportStatus = "DONE" | "PARTIAL" | "BLOCKED" | "FAILED";
export type RiskLevel = "high" | "low";
export type ResolveHow = "diff" | "check" | "review" | "labelled-unverified" | "owner-notified" | "manager-ok";

/** How one need of a report was met. */
export interface Clearing {
  how: ResolveHow;
  at: string;
  ref: string;
}

/** The record of one worker report (`verify/<key>/<rid>.json`). `mgrOffset` = size of the manager transcript when the worker stopped; the gate reads only from there. */
export interface ReportRecord {
  v: 1;
  /** `r-` + the first 8 characters of the agent id. */
  rid: string;
  key: string;
  agentId: string;
  role: string;
  model: string;
  cwd: string;
  at: string;
  status: ReportStatus | null;
  briefHash: string;
  files: string[];
  commits: string[];
  risk: { level: RiskLevel; reasons: string[] };
  checks: ClaimCheck[];
  shape: { chars: number; reshaped: boolean; overflow?: string };
  need: "none" | "verify";
  spot: boolean;
  resolved?: Clearing;
  /** The report changed interface files, so a picture of the screen has to be looked at (verify.screen.ts). Absent on older records. */
  screen?: true;
  /** A screen record with two needs, one already met: kept until the other is, then `resolved`. */
  cleared?: { screen?: Clearing; other?: Clearing };
  blocks: number;
  mgrOffset: number;
  label: string;
  /** Masked head of the brief (TRACK_BRIEF_CHARS), kept for the track record. */
  brief?: string;
  /** The worker's track record when this report was made (accuracy percent over `n` samples; null while n is below TRACK_MIN_SAMPLES). */
  track?: { acc: number | null; n: number };
}

/** One line of the track record (P2): how a report turned out, per role and model. */
export interface TrackLine {
  at: string;
  role: string;
  model: string;
  rid: string;
  briefHash: string;
  outcome: "ok" | "wrong" | "format";
  source: "claims" | "review" | "check" | "revert" | "status";
  /** Manager, masked brief head and edited files of the report: what "the same task" (escalation) is matched on. */
  key?: string;
  brief?: string;
  files?: string[];
  /** The project (lower-cased key of the report's cwd) and, on a `claims` or `check` line, the claim kinds that were wrong: what lessons learn from. */
  project?: string;
  claim?: string[];
}

/** One line queued for a manager (`heartbeat/<key>/_alerts.jsonl`). */
export interface Alert {
  id: string;
  at: number;
  kind: "verify" | "watch" | "voice";
  agentId?: string;
  /** At most ALERT_TEXT_MAX characters. */
  text: string;
}

/** A watchdog episode (`supervise/<day>.jsonl`): what was detected on which worker, and how far the ladder went. */
export interface Episode {
  at: string;
  key: string;
  agentId: string;
  role: string;
  kind: "hang" | "polling" | "overtime" | "pseudo-work" | "wait-dead" | "wait-cycle" | "long-cmd" | "over-budget" | "reread" | "fulltest" | "loop";
  step: "alert" | "auto-stop" | "owner";
  tokens: number;
  endedAt?: string;
  acted?: "manager" | "host" | "cleared" | "none";
}

/** Manager state saved before compaction (P2: `brain/<project>/_checkpoint.json`), so the next session re-injects only what the task needs. */
export interface CheckpointFile {
  v: 1;
  /** Session the state belongs to. */
  session: string;
  at: string;
  /** Context use (percent) when it was written, and which checkpoint wrote it. */
  contextPct: number;
  by: "deterministic" | "llm";
  /** Task lines still open (≤ CHECKPOINT_LIST_MAX), decisions made this session (record ids), and rids whose verification is still pending. */
  openTasks: string[];
  decisions: string[];
  pendingVerifications: string[];
  /** Files and commits the current task touches; used to pick which brain notes to load. */
  refs: string[];
}

/** Marks a label line in the manager's context. */
export const VERIFY_LABEL_PREFIX = "[verify ";
/** Marks a watchdog line in the manager's context. */
export const WATCH_LABEL_PREFIX = "[watch ";
/** The manager's explicit "I did not verify this report" token: `[unverified r-1a2b3c4d]`. */
export const UNVERIFIED_PREFIX = "[unverified ";
/** Matches the `[unverified r-…]` token and captures the rid. */
export const UNVERIFIED_RE = /\[unverified (r-[0-9a-z]{4,40})\]/gi;
/** Opens the Stop gate's block reason; the manager reads it, the owner's chat hides it (chat.events.map.ts). */
export const GATE_FEEDBACK_PREFIX = "Unverified worker reports: ";
/** Report ids look like `r-1a2b3c4d`. */
export const RID_RE = /\br-[0-9a-z]{8}\b/gi;
export const RID_PREFIX = "r-";
export const RID_LENGTH = 8;

/** Worker report size cap in characters; overflow is stored and linked, not injected. */
export const REPORT_CAP_CHARS = 2500;
/** Longest alert line, and the most alert lines and characters one delivery carries. */
export const ALERT_TEXT_MAX = 240;
export const ALERT_DRAIN_MAX = 5;
export const ALERT_DRAIN_CHARS = 800;
/** Most entries in each list of a checkpoint file. */
export const CHECKPOINT_LIST_MAX = 20;
/** Chance (percent) that a low-risk report is spot-checked, by model family. */
export const SPOT_RATE: Readonly<Record<"opus" | "sonnet" | "haiku", number>> = { opus: 5, sonnet: 10, haiku: 20 };

/** Report id for a worker: `r-` plus the first RID_LENGTH characters of its agent id. */
export const ridOf = (agentId: string): string => `${RID_PREFIX}${agentId.slice(0, RID_LENGTH)}`;
