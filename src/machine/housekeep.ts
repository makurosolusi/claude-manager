import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { gitRoot } from "../claude/claude.paths.ts";
import { openDb } from "../db/db.schema.ts";
import { cursorDir } from "../events/events.deliver.ts";
import { consolidateAll, type ConsolidateResult } from "../brain/brain.consolidate.ts";
import { hygieneAll } from "../brain/brain.hygiene.ts";
import { autopilotOn, recordAutopilot } from "../policy/autopilot.record.ts";
import type { ClaudeProject } from "../server/claude.types.ts";
import { previewCleanup, runCleanup } from "./cleanup.service.ts";
import { cleanWorktrees, type WorktreeResult } from "./housekeep.worktrees.ts";
import { housekeepDue, touchHousekeepStamp } from "./housekeep.stamp.ts";
import { moveToTrash, underLock } from "./trash.store.ts";

// Autopilot housekeeping: only what claude-manager or its agents created (agent worktrees, its backups, its own
// leftovers, event cursors); never user data. Runs at most once per 24 h, with no prompt.

const DAY_MS = 86_400_000;
const BACKUPS_KEEP_NEWEST = 20;
const BACKUPS_KEEP_DAYS = 30;
const CURSORS_KEEP_DAYS = 30;
const RECENT_CWDS = 200;
const CLEANUP_ITEMS = ["vault-forgotten", "cm-leftovers"] as const;
/** `<ISO stamp with : and . as ->-<8 hex>-<name>` as backupPath() names them; anything else in backups/ is not ours to move. */
const BACKUP_NAME = /^\d{4}-\d\d-\d\dT[\d-]+Z-[0-9a-f]{8}-(.+)$/;
const AGENT_WORKTREE = /^(.+?)\/\.claude\/worktrees\//;

export interface HousekeepResult {
  /** Why nothing ran, or null. */
  skipped: "autopilot off" | "ran less than 24 h ago" | null;
  dryRun: boolean;
  worktrees: WorktreeResult;
  backups: { moved: number; kept: number };
  cleanup: { moved: number; bytes: number };
  cursors: { removed: number };
  /** Brain notes archived (stale 14 days), merged (same note, same refs) and closed (open tasks whose T-refs are all closed). */
  brain: { archived: number; merged: number; closed: number };
  /** The weekly brain consolidation: projects that got a call, notes it updated and removed, and what it cost. */
  consolidate: ConsolidateResult;
  /** The one-line summary that was (or, for a dry run, would be) recorded; "" when nothing was done. */
  summary: string;
}

export interface HousekeepOptions { dryRun?: boolean; force?: boolean; now?: number; projects?: () => ClaudeProject[] }

const empty = (skipped: HousekeepResult["skipped"], dryRun: boolean): HousekeepResult => ({
  skipped, dryRun, worktrees: { removed: 0, kept: 0, bytes: 0, branches: 0, keptIgnored: 0 }, backups: { moved: 0, kept: 0 }, cleanup: { moved: 0, bytes: 0 }, cursors: { removed: 0 }, brain: { archived: 0, merged: 0, closed: 0 },
  consolidate: { projects: 0, updated: 0, removed: 0, costUsd: 0 }, summary: "",
});

/** Recent project cwds from the usage db, unmasked (the dashboard's privacy mode must not change which folders we look at). */
function recentProjects(): ClaudeProject[] {
  const db = openDb();
  try {
    const rows = db.query<{ cwd: string }, [number]>(`SELECT project_cwd AS cwd FROM sessions WHERE project_cwd IS NOT NULL AND project_cwd != '' GROUP BY project_cwd ORDER BY MAX(last_ts) DESC LIMIT ?`).all(RECENT_CWDS);
    return rows.filter((r) => existsSync(r.cwd)).map(({ cwd }) => {
      const root = AGENT_WORKTREE.exec(cwd)?.[1] ?? gitRoot(cwd); // an agent's cwd leads back to the repo it belongs to
      return { cwd, path_display: cwd, name: cwd.slice(cwd.lastIndexOf("/") + 1), manager: false, root };
    });
  } finally {
    db.close();
  }
}

/** Deletes files older than `days` in `dir` that pass `own`; returns how many (dry run: how many would go). */
function sweep(dir: string, days: number, nowMs: number, dryRun: boolean, own: (name: string) => boolean): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const name of readdirSync(dir).filter(own)) {
    const p = join(dir, name);
    if (nowMs - statSync(p).mtimeMs < days * DAY_MS) continue;
    if (!dryRun) rmSync(p, { force: true });
    n++;
  }
  return n;
}

/** Old backups: per backed-up file name keep the newest BACKUPS_KEEP_NEWEST and anything younger than BACKUPS_KEEP_DAYS; the rest goes to the trash. */
async function trimBackups(nowMs: number, dryRun: boolean): Promise<HousekeepResult["backups"]> {
  const dir = join(appDir(), "backups");
  if (!existsSync(dir)) return { moved: 0, kept: 0 };
  const byName = new Map<string, { file: string; ms: number; bytes: number }[]>();
  for (const file of readdirSync(dir)) {
    const name = BACKUP_NAME.exec(file)?.[1];
    if (!name) continue;
    const st = statSync(join(dir, file));
    if (st.isFile()) byName.set(name, [...(byName.get(name) ?? []), { file, ms: st.mtimeMs, bytes: st.size }]);
  }
  const old = [...byName.values()].flatMap((list) => list.sort((a, b) => b.ms - a.ms).slice(BACKUPS_KEEP_NEWEST)).filter((b) => nowMs - b.ms >= BACKUPS_KEEP_DAYS * DAY_MS);
  const total = [...byName.values()].reduce((s, l) => s + l.length, 0);
  if (dryRun || !old.length) return { moved: dryRun ? old.length : 0, kept: total - (dryRun ? old.length : 0) };
  const entries = old.map((b) => ({ root: "cm" as const, rel: `backups/${b.file}`, bytes: b.bytes, abs: join(dir, b.file) }));
  // ponytail: no CleanupId for backups, so the batch is labelled cm-leftovers (also claude-manager's own files); give it its own id if the trash UI needs to tell them apart.
  const { moved } = await underLock(() => moveToTrash("cm-leftovers", entries, new Date(nowMs)), true);
  return { moved: moved.length, kept: total - moved.length };
}

/** The two claude-manager cleanup items through the normal preview and run (retention, protection and trash rules apply). */
async function runItems(dryRun: boolean, projects: () => ClaudeProject[]): Promise<HousekeepResult["cleanup"]> {
  const out = { moved: 0, bytes: 0 };
  for (const item of CLEANUP_ITEMS) {
    try {
      const preview = await previewCleanup(item, undefined, { projects });
      if (preview.blocked || !preview.count) continue;
      if (dryRun) { out.moved += preview.count; out.bytes += preview.bytes; continue; }
      const res = await runCleanup(preview.planId, { projects });
      out.moved += res.moved;
      out.bytes += res.bytes;
    } catch (err) {
      console.error(`housekeep: cleanup ${item} skipped: ${(err as Error).message}`);
    }
  }
  return out;
}

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

/** One line describing what was done (only the categories that did something); "" when nothing. */
export function summarize(r: HousekeepResult): string {
  const parts = [
    r.worktrees.removed && `${r.dryRun ? "would remove" : "removed"} ${r.worktrees.removed} agent worktrees (${mb(r.worktrees.bytes)})`,
    r.backups.moved && `${r.backups.moved} old backups to trash`,
    r.cleanup.moved && `${r.cleanup.moved} leftover entries to trash (${mb(r.cleanup.bytes)})`,
    r.cursors.removed && `${r.cursors.removed} old event cursors`,
    r.brain.archived && `${r.brain.archived} stale brain notes archived`,
    r.brain.merged && `${r.brain.merged} duplicate brain notes merged`,
    r.brain.closed && `${r.brain.closed} finished brain tasks closed`,
    (r.consolidate.updated || r.consolidate.removed) && `brain consolidated (${r.consolidate.updated} notes rewritten, ${r.consolidate.removed} removed)`,
  ].filter(Boolean);
  return parts.join(", ");
}

/**
 * Autopilot housekeeping, at most once per 24 h and only while autopilot is on. A dry run reports what would happen and
 * changes nothing (stamp included). Never throws; every failure is logged with its context.
 */
export async function housekeep(opts: HousekeepOptions = {}): Promise<HousekeepResult> {
  const dryRun = opts.dryRun ?? false;
  const nowMs = opts.now ?? Date.now();
  try {
    if (!autopilotOn()) {
      // Stamped too, so the SessionStart hook doesn't respawn this on every session while autopilot is off.
      if (!dryRun) touchHousekeepStamp();
      return empty("autopilot off", dryRun);
    }
    if (!dryRun && !opts.force && !housekeepDue(nowMs)) return empty("ran less than 24 h ago", dryRun);
    if (!dryRun) touchHousekeepStamp(); // claimed first: a crash or a second process must not retry in a loop
    const r = empty(null, dryRun);
    const projects = opts.projects ?? recentProjects;
    const list = projects();
    r.worktrees = cleanWorktrees(list.map((p) => p.root), nowMs, dryRun);
    const step = async <T>(what: string, fn: () => T | Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        console.error(`housekeep: ${what} skipped: ${(err as Error).message}`);
        return fallback;
      }
    };
    r.backups = await step("backups", () => trimBackups(nowMs, dryRun), r.backups);
    r.cleanup = await step("cleanup items", () => runItems(dryRun, () => list), r.cleanup);
    r.brain = await step("brain hygiene", () => hygieneAll(nowMs, dryRun), r.brain);
    r.consolidate = await step("brain consolidate", () => consolidateAll(nowMs, dryRun), r.consolidate);
    r.cursors.removed = await step("event cursors", () => sweep(cursorDir(), CURSORS_KEEP_DAYS, nowMs, dryRun, (n) => n.endsWith(".json")), 0);
    r.summary = summarize(r);
    if (r.summary && !dryRun) await recordAutopilot("cleaned", null, r.summary);
    return r;
  } catch (err) {
    console.error(`housekeep: failed: ${err instanceof Error ? err.message : String(err)}`);
    return empty(null, dryRun);
  }
}
