import type { MacPart } from "../machine/mac.parts.ts";

/** OS memory pressure; "unknown" when it can't be read. */
export type Pressure = "normal" | "warning" | "critical" | "unknown";
/** One mounted volume that holds a root we care about. */
export interface DiskFree { mount: string /* `~/…`, `/` or a basename; never another absolute path */; totalBytes: number; freeBytes: number; roots: ("home" | "claude" | "claude-manager" | "temp")[] }
/** GET /api/machine/system. */
export interface SystemView { platform: "darwin" | "linux" | "other"; cpus: number; load: [number, number, number];
  cpuPct?: number | null /* real use of all cores, 0-100; null = the ticks did not move */;
  mem: { totalBytes: number; availableBytes: number | null /* null = unreadable */; pressure: Pressure; swapUsedBytes: number | null; swapTotalBytes: number | null };
  disks: DiskFree[]; sampledAt: string; errors: string[] }
/** What sets how many helpers fit (`capLimit`, worker.governor.ts). */
export type HelperLimit = "most" | "memory" | "memory-short" | "processor";
/** A user of processor or memory: one of claude-manager's own groups, a known part of macOS, or an app by its name; never a path or an argument. */
export type Who = { group: "managers" | "self" | "sessions" } | { mac: MacPart } | { name: string };
/** GET /api/machine/now?chat=<manager id>. */
export interface MachineNow {
  system: SystemView;
  /** What one manager may run at once, by the governor's own rule, and what sets it. */
  helpers: { fit: number; most: number; limit: HelperLimit; here: number; elsewhere: number;
    /** The last launch of this chat that was held, while it is recent; else null. */
    held: { at: string; by: "memory" | "processor" } | null };
  /** Who uses the most, hardest first; null in privacy mode or when processes can't be read. */
  top: { cpu: { who: Who; pct: number }[]; memory: { who: Who }[] } | null;
}
/** Who a process belongs to (§6). Only the KILLABLE set can be stopped from the page. */
export type ProcClass = "self" | "host" | "host-stray" | "dashboard" | "dashboard-leftover" | "mcp" | "mcp-orphan" | "manager" | "manager-child"
  | "manager-leftover" | "interactive" | "claude-detached" | "zombie" | "chrome-headless" | "bun-orphan";
/** The process classes the page may stop; everything else is refused. */
export const KILLABLE: readonly ProcClass[] = ["host-stray", "dashboard-leftover", "mcp-orphan", "manager-leftover", "claude-detached", "chrome-headless", "bun-orphan"];
/** One process row; `label` is the program plus a safe detail (port, script, manager id), never raw args. */
export interface ProcRow { pid: number; ppid: number; cls: ProcClass; label: string; rssMb: number; cpu: number; ageSec: number;
  startedAt: string /* scan time minus etime */; managerId: string | null; tty: boolean; killable: boolean; why: string }
/** Catalogue ids; the browser only ever sends one of these, never a path. */
export type CleanupId = "transcripts" | "file-history" | "shell-snapshots" | "debug-logs" | "legacy-dirs" | "plans" | "paste-cache"
  | "session-env" | "plugin-orphans" | "vault-forgotten" | "cm-leftovers";
/** What a trash batch holds. Wider than CleanupId on purpose: browser profiles are never a clean-up item. */
export type TrashItemId = CleanupId | typeof PROFILE_TRASH_ITEM;
/** The item of a trash batch of deleted browser profiles: it holds saved logins. */
export const PROFILE_TRASH_ITEM = "browser-profiles";
/** One measured area. `cleanup` is null when the area is shown only. */
export interface UsageRow { id: string; group: "claude" | "claude-manager" | "temp"; label: string; path_display: string; bytes: number;
  files: number; partial: boolean; cleanup: CleanupId | null; note: string | null;
  /** What its clean-up would move now; null = not known or no clean-up. */
  reclaimBytes: number | null; reclaimCount: number | null }
/** One 5-minute bucket: the worst moment in it. */
export interface LoadPoint { at: number; memUsedPct: number | null; loadPct: number | null; diskFreeBytes: number | null }
/** GET /api/machine/history. */
export interface MachineHistory { points: LoadPoint[] /* oldest first, ≤ 288 */; tidied: { at: string; moved: number; size: string } | null }
/** Transcripts per `~/.claude/projects/<slug>`, the 50 largest. */
export interface ProjectUsage { slug: string; path_display: string; bytes: number; sessions: number; oldestAt: string | null; newestAt: string | null }
/** GET /api/machine/usage. */
export interface UsageView { status: "idle" | "scanning" | "error"; scannedAt: string | null; tookMs: number | null; rows: UsageRow[];
  projects: ProjectUsage[]; totalBytes: number; error: string | null; partialReason: string | null }
/** POST /api/machine/cleanup/preview answer; `blocked` set = run is refused (e.g. retention unknown). */
export interface CleanupPreview { planId: string; item: CleanupId; olderThanDays: number; retentionDays: number | null; count: number; bytes: number;
  protectedSkipped: number; sample: string[] /* ≤20 display paths */; blocked: string | null; expiresAt: string;
  /** Set when the time budget ran out: only the entries checked so far are in the plan. */ partialReason: string | null }
/** POST /api/machine/cleanup/run answer: what moved to the trash and what was skipped (`partialReason` as in the preview). */
export interface CleanupResult { batch: string; moved: number; bytes: number; skipped: { reason: string; count: number }[]; partialReason: string | null }
/** One trash batch; `attention` set = it needs a person (never auto-purged) and Restore walks its files. */
export interface TrashBatch { id: string; item: TrashItemId; createdAt: string; expiresAt: string; count: number; bytes: number; restorable: boolean; attention?: string }
/** GET /api/machine/trash. */
export interface TrashView { batches: TrashBatch[]; totalBytes: number; retentionDays: number }
/** POST /api/machine/trash/restore: the trash afterwards plus how many went back, stayed, and why. */
/** `renamed`: browser profiles that came back under another name because theirs is in use again. */
export type RestoreResult = TrashView & { restored: number; kept: number; skipped: { reason: string; count: number }[]; renamed?: { from: string; to: string }[] };
/** A process the browser asks to stop; `startedAt` guards against pid reuse. */
export interface KillTarget { pid: number; startedAt: string }
/** Per-pid outcome of POST /api/machine/kill. */
export interface KillResult { pid: number; outcome: "stopped" | "killed" | "gone" | "refused"; message: string }
/** One app in GET /api/machine/apps: memory per app (helpers included), how long it sat unused and, when worth closing, why. */
export interface AppRow { asn: string; pid: number; startedAt: string; bundleId: string; name: string; memBytes: number; freedBytes: number;
  cpu: number; procs: number; idleMin: number | null; protected: string | null;
  suggest: { score: number; extraWorkers: number; why: string } | null }
/** POST /api/machine/apps/quit: the app as the page listed it (all four identity fields are rechecked) and what to do with it. `force` needs a quit that was ignored first. */
export interface AppQuitTarget { asn: string; pid: number; startedAt: string; bundleId: string; mode: "show" | "quit" | "force"; confirm: true; confirmForce?: true }
/** What came of it; `still-running` = the app ignored the quit (Force quit is then offered). */
export interface AppQuitResult { outcome: "shown" | "quit" | "still-running" | "killed" | "gone" | "refused"; message: string }
/** GET /api/machine/apps: suggestions first, then the biggest apps. `error` set = nothing was suggested. */
export interface AppsView { supported: boolean; apps: AppRow[]; availableBytes: number; cap: number; ratio: number; activitySince: string | null;
  metric: "footprint" | "rss"; scannedAt: string; error?: string; privacy?: true }
