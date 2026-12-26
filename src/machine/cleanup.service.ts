import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { CliError } from "../cli.error.ts";
import type { CleanupId, CleanupPreview, CleanupResult } from "../server/machine.types.ts";
import { inspect, isCleanupId, itemRoot, listEntries, signature, usesRetention, verdict, type Candidate, type SelectCtx } from "./cleanup.catalog.ts";
import { protectedSessions, psClaude, retention, type ProtectDeps, type Retention } from "./cleanup.protect.ts";
import { displayPath, maskHome } from "./disk.walk.ts";
import { moveToTrash, rootDir, trashDir, underLock, type RenameFn } from "./trash.store.ts";

// Preview and run of one cleanup (PLAN/18 §4, §7). A preview is a server-side plan of entries; a run re-checks every
// entry against fresh retention and protection, then moves what still matches to the trash.

/** How long a preview's plan can be run. */
export const PLAN_TTL_MS = 5 * 60_000;
/** Skip reason of an entry the budget didn't reach. */
const LATE = "not checked in time";
const SAMPLE_MAX = 20;
const MAX_DAYS = 3650;
const INSPECT_CONCURRENCY = 16;
/** One time budget for all of a preview's (or a run's) inspecting, so many big entries can't each take the walk cap. */
export const BUDGET_MS = 60_000;

/** Injected by tests; the server passes `projects` (its db) and leaves the rest. */
export interface CleanupDeps extends ProtectDeps { rename?: RenameFn; budgetMs?: number }

interface Plan { preview: CleanupPreview; rels: string[]; sigs: Map<string, string>; expiresMs: number }
const plans = new Map<string, Plan>();

const clock = (deps: CleanupDeps) => (deps.now ?? Date.now)();

/** Fresh R, protected set and selection context; `olderThanDays` absent means R. */
async function context(item: CleanupId | "sizes", olderThanDays: number | undefined, deps: CleanupDeps): Promise<{ ctx: SelectCtx; ret: Retention }> {
  // Without the project list R could be read too short, so a missing list is our bug, never "no projects".
  if (!deps.projects) throw new CliError(`cleanup ${item}: no project list was passed`, 1, "server");
  const projects = await deps.projects();
  const nowMs = clock(deps);
  const [ret, prot] = await Promise.all([retention(projects, deps.managed), protectedSessions(deps.liveClaude ?? (() => psClaude(nowMs)))]);
  if (prot.why) console.warn(`machine: cleanup ${item}: ${prot.why}`);
  return { ctx: { nowMs, days: olderThanDays ?? ret.days, prot }, ret };
}

/** Inspects `rels` in order within one budget; `out[i]` matches `rels[i]`, and entries past the deadline are left out. */
async function inspectAll(item: CleanupId, rels: string[], budgetMs: number): Promise<{ out: (Candidate | null)[]; partialReason: string | null }> {
  const deadline = performance.now() + budgetMs;
  const out: (Candidate | null)[] = [];
  for (let i = 0; i < rels.length; i += INSPECT_CONCURRENCY) {
    if (performance.now() >= deadline) break;
    out.push(...(await Promise.all(rels.slice(i, i + INSPECT_CONCURRENCY).map((r) => inspect(itemRoot(item), r, deadline)))));
  }
  const cut = out.length < rels.length || out.some((c) => c?.partial?.startsWith("time cap"));
  return { out, partialReason: cut ? `ran out of its ${Math.round(budgetMs / 1000)} s budget after ${out.length} of ${rels.length} entries; preview again for the rest` : null };
}

/** The nearest existing dir at or above `path` (the trash dir may not exist yet). */
async function existingDev(path: string): Promise<number | null> {
  for (let p = path; ; p = dirname(p)) {
    const st = await stat(p).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return null;
      throw new Error(`machine: cleanup: stat ${displayPath(p)}: ${err.message}`, { cause: err });
    });
    if (st) return st.dev;
    if (dirname(p) === p) return null;
  }
}

/** Rename can't cross disks, so a root on another disk than the trash is blocked up front. */
async function diskBlocked(item: CleanupId): Promise<string | null> {
  const root = rootDir(itemRoot(item));
  const [a, b] = await Promise.all([existingDev(root), existingDev(trashDir())]);
  return a !== null && b !== null && a !== b ? `The trash is on another disk than ${displayPath(root)}; cleanup isn't possible here.` : null;
}

const blockedFor = (item: CleanupId, ret: Retention) => (usesRetention(item) ? ret.blocked : null);

/** Drops expired plans that nobody asked for again (an asked-for one answers 410 first). */
function prune(nowMs: number): void {
  for (const [id, p] of plans) if (p.expiresMs + PLAN_TTL_MS < nowMs) plans.delete(id);
}

const totalBytes = (list: Candidate[]) => list.reduce((s, c) => s + c.bytes, 0);

/** The one rule of what `item` would move under `ctx`: the preview and the scan's figures both come from here. */
async function select(item: CleanupId, ctx: SelectCtx, ret: Retention, budgetMs: number) {
  const blocked = blockedFor(item, ret) ?? (await diskBlocked(item));
  const picked: Candidate[] = [];
  let protectedSkipped = 0;
  let partialReason: string | null = null;
  if (!blocked) {
    const found = await inspectAll(item, await listEntries(item), budgetMs);
    partialReason = found.partialReason;
    for (const c of found.out) {
      const v = c ? verdict(item, c, ctx) : "no";
      if (v === "yes") picked.push(c!);
      else if (v === "protected") protectedSkipped++;
    }
  }
  return { blocked, picked, protectedSkipped, partialReason };
}

/** What a default preview of each item would move now, within one shared budget; blocked, failed or unfinished items are left out. */
export async function reclaimFigures(items: readonly CleanupId[], deps: CleanupDeps, signal?: AbortSignal): Promise<Map<CleanupId, { bytes: number; count: number }>> {
  const deadline = performance.now() + (deps.budgetMs ?? BUDGET_MS);
  const out = new Map<CleanupId, { bytes: number; count: number }>();
  const { ctx, ret } = await context("sizes", undefined, deps);
  for (const item of items) {
    signal?.throwIfAborted();
    const left = deadline - performance.now();
    if (left <= 0) break;
    try {
      const s = await select(item, ctx, ret, left);
      if (!s.blocked && !s.partialReason) out.set(item, { bytes: totalBytes(s.picked), count: s.picked.length });
    } catch (err) {
      console.warn(`machine: cleanup ${item}: size not known: ${maskHome((err as Error).message)}`);
    }
  }
  return out;
}

/** POST /cleanup/preview: what `item` would move now, held as a plan for PLAN_TTL_MS. */
export async function previewCleanup(item: CleanupId, olderThanDays?: number, deps: CleanupDeps = {}): Promise<CleanupPreview> {
  if (!isCleanupId(item)) throw new CliError(`unknown cleanup item ${JSON.stringify(item)}`, 1, "invalid");
  if (olderThanDays !== undefined && !(Number.isInteger(olderThanDays) && olderThanDays >= 1 && olderThanDays <= MAX_DAYS)) {
    throw new CliError(`olderThanDays must be a whole number from 1 to ${MAX_DAYS}`, 1, "invalid");
  }
  const { ctx, ret } = await context(item, olderThanDays, deps);
  const { blocked, picked, protectedSkipped, partialReason } = await select(item, ctx, ret, deps.budgetMs ?? BUDGET_MS);
  prune(ctx.nowMs);
  const planId = randomUUID();
  const expiresMs = ctx.nowMs + PLAN_TTL_MS;
  const preview: CleanupPreview = {
    planId, item, olderThanDays: ctx.days, retentionDays: ret.blocked ? null : ret.days,
    count: picked.length, bytes: totalBytes(picked), protectedSkipped,
    sample: picked.slice(0, SAMPLE_MAX).map((c) => displayPath(c.abs)), blocked, expiresAt: new Date(expiresMs).toISOString(), partialReason,
  };
  plans.set(planId, { preview, rels: picked.map((c) => c.rel), sigs: new Map(picked.map((c) => [c.rel, c.sig])), expiresMs });
  return preview;
}

/** Why one planned entry may not move now; null when it still may. */
async function recheck(item: CleanupId, plan: Plan, rel: string, c: Candidate | null, rootReal: string, ctx: SelectCtx): Promise<string | null> {
  if (!c) return "gone";
  if (c.sig !== plan.sigs.get(rel)) return "changed";
  if (c.partial) return "not fully readable";
  const why = await misplaced(c, rootReal);
  if (why) return why;
  const v = verdict(item, c, ctx);
  return v === "yes" ? null : v === "protected" ? "protected" : "changed";
}

/** Resolves and stats the entry now: why it is no longer the inspected one inside its folder, or null. */
async function misplaced(c: Candidate, rootReal: string): Promise<"gone" | "outside its folder" | "changed" | null> {
  // The parent's real path must stay inside the root's; the entry itself is never resolved, so a link moves as a link.
  const parent = await realpath(dirname(c.abs)).catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? "gone" : null));
  if (parent === "gone") return "gone";
  if (parent === null || (parent !== rootReal && !parent.startsWith(rootReal + sep))) return "outside its folder";
  const sig = await signature(c.root, c.rel);
  return sig === null ? "gone" : sig === c.sig ? null : "changed";
}

/** POST /cleanup/run: re-checks every planned entry and moves what still matches to a new trash batch. */
export async function runCleanup(planId: string, deps: CleanupDeps = {}): Promise<CleanupResult> {
  const plan = plans.get(planId);
  if (!plan) throw new CliError("unknown cleanup plan; preview again", 1, "not_found");
  const { item } = plan.preview;
  if (clock(deps) > plan.expiresMs) {
    plans.delete(planId);
    throw new CliError("this cleanup plan expired; preview again", 1, "gone");
  }
  if (plan.preview.blocked) throw new CliError(plan.preview.blocked, 1, "conflict");
  return underLock(async () => {
    plans.delete(planId);
    const { ctx, ret } = await context(item, plan.preview.olderThanDays, deps);
    const blocked = blockedFor(item, ret);
    if (blocked) throw new CliError(blocked, 1, "conflict");
    const rootReal = await realpath(rootDir(itemRoot(item))).catch((err: unknown) => {
      throw new Error(`machine: cleanup ${item}: resolve its ${itemRoot(item)} folder: ${(err as Error).message}`, { cause: err });
    });
    const skipped = new Map<string, number>();
    const skip = (reason: string, n = 1) => skipped.set(reason, (skipped.get(reason) ?? 0) + n);
    const ok: Candidate[] = [];
    // ponytail: the lstat/realpath checks and the rename are separate syscalls; an entry swapped in that window (by
    // something racing us inside ~/.claude) still moves into the trash, where restore puts it back. Closing it needs
    // renameat on held directory fds, which Bun doesn't expose.
    const { out: fresh, partialReason: checkCut } = await inspectAll(item, plan.rels, deps.budgetMs ?? BUDGET_MS);
    for (const [i, rel] of plan.rels.entries()) {
      // Only entries checked within the budget move.
      const why = i < fresh.length ? await recheck(item, plan, rel, fresh[i]!, rootReal, ctx) : LATE;
      if (why) skip(why);
      else ok.push(fresh[i]!);
    }
    // Claude Code's own sweep may delete an entry between the recheck and the rename: moveToTrash counts it as gone.
    // Each entry is resolved and compared once more right before its own rename, and its session protection is read fresh:
    // earlier renames in the batch take time, and a session may start or resume meanwhile. A failed read protects all.
    // ponytail: one `ps` per entry, so a move pass ends at the same budget as a check pass. A write nested inside a dir
    // entry after its walk changes neither the dir's own stat nor the session set, so it moves along to the trash, where
    // restore puts it back; catching it needs a second walk of every entry.
    const refused = new Map<string, number>();
    const deadline = performance.now() + (deps.budgetMs ?? BUDGET_MS);
    const guard = async (c: Candidate) => {
      if (performance.now() >= deadline) return LATE;
      const prot = await protectedSessions(deps.liveClaude ?? (() => psClaude(clock(deps))));
      if (verdict(item, c, { ...ctx, prot }) !== "yes") return "protected";
      return misplaced(c, rootReal);
    };
    const recheckNow = async (c: Candidate) => {
      const why = await guard(c);
      if (why && why !== "gone") refused.set(why, (refused.get(why) ?? 0) + 1);
      return why;
    };
    const entries = ok.map((c) => ({ root: c.root, rel: c.rel, bytes: c.bytes, abs: c.abs, recheck: () => recheckNow(c) }));
    const { batch, moved, failed, gone } = await moveToTrash(item, entries, new Date(ctx.nowMs), deps.rename);
    if (gone) skip("gone", gone);
    for (const [why, n] of refused) skip(why, n);
    const unmoved = failed - gone - [...refused.values()].reduce((a, b) => a + b, 0);
    if (unmoved) skip("could not move", unmoved);
    const moveCut = refused.has(LATE) ? "ran out of time while moving; preview again for the rest" : null;
    const partialReason = checkCut ?? moveCut;
    const bytes = moved.reduce((s, e) => s + e.bytes, 0);
    console.info(`machine: cleanup ${item}: moved ${moved.length} (${bytes} bytes), skipped ${plan.rels.length - moved.length} (${skipped.get("gone") ?? 0} already gone)${partialReason ? `; ${partialReason}` : ""}`);
    return { batch, moved: moved.length, bytes, skipped: [...skipped].map(([reason, count]) => ({ reason, count })), partialReason };
  });
}
