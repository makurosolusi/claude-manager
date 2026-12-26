import { chmod, lstat, mkdir, rename as fsRename, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import type { RestoreResult, TrashItemId, TrashView } from "../server/machine.types.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { attention, BATCH_ID, batches, code, DAY_MS, DIR_MODE, msg, readManifest, TRASH_RETENTION_DAYS, trashDir, view, writeManifest, type ManifestEntry } from "./trash.manifest.ts";
import { restoreByWalk, restoreFromManifest } from "./trash.restore.ts";

// The cleanup trash (PLAN/18 §7.2): moves, restores, empties and purges. Layout and manifest live in trash.manifest.ts.

export { rootDir, trashDir, TRASH_RETENTION_DAYS, type ManifestEntry, type TrashRoot } from "./trash.manifest.ts";
/** An entry to move: `abs` must be `rootDir(root)/rel` (the caller has checked it). `recheck` runs right before its rename; a reason skips it. */
export interface MoveEntry extends ManifestEntry { abs: string; recheck?: () => Promise<string | null> }
export type RenameFn = (from: string, to: string) => Promise<void>;
/** What moveToTrash did: `failed` entries did not move; `gone` is the part of them that vanished (ENOENT) first. */
export interface MoveResult { batch: string; moved: ManifestEntry[]; failed: number; gone: number }

/** The pending manifest is rewritten with progress after this many entries. */
const PROGRESS_EVERY = 100;
const LOCKED = "Another cleanup or trash purge is running. Try again in a moment.";

/** Serializes cleanup runs, restores, empties and purges across dashboards. */
export const machineLockPath = () => join(appDir(), "machine", "machine.lock");

/** Runs `fn` under the machine lock; a held lock is "locked" (423) at once instead of a wait. */
export async function underLock<T>(fn: () => Promise<T>, wait = false): Promise<T> {
  let entered = false;
  try {
    return await withFileLock(machineLockPath(), () => ((entered = true), fn()), wait ? {} : { timeoutMs: 0 });
  } catch (err) {
    if (!entered && err instanceof CliError && err.reason === "conflict") throw new CliError(LOCKED, 1, "locked");
    throw err;
  }
}

const strip = ({ root, rel, bytes }: ManifestEntry): ManifestEntry => ({ root, rel, bytes });

/** EXDEV: moves everything back, then answers 409. Anything that can't go back stays restorable in the pending batch. */
async function rollBack(item: TrashItemId, batch: string, dir: string, moved: MoveEntry[], rename: RenameFn): Promise<never> {
  const stuck: string[] = [];
  for (const m of [...moved].reverse()) {
    await rename(join(dir, "files", m.root, m.rel), m.abs).catch((err: unknown) => void stuck.push(`${m.root}/${m.rel}: ${code(err) ?? msg(err)}`));
  }
  if (stuck.length) {
    throw new Error(`machine: cleanup ${item}: trash is on another disk and ${stuck.length} entries could not move back; they stay restorable in trash batch ${batch} (${stuck.slice(0, 3).join("; ")})`);
  }
  await rm(dir, { recursive: true, force: true });
  throw new CliError("trash is on another disk; nothing was moved", 1, "conflict");
}

/**
 * Moves `entries` into a new batch with rename only. The manifest is written (pending, listing every intended entry)
 * before the first move, refreshed every PROGRESS_EVERY entries and finalised at the end, so no crash or full disk
 * leaves a moved file that restore can't find. EXDEV moves everything back and answers 409; any other failure of one
 * entry skips it (ENOENT counts as `gone`), logged as one line per batch. Call under `underLock`.
 */
export async function moveToTrash(item: TrashItemId, entries: MoveEntry[], now: Date, rename: RenameFn = fsRename): Promise<MoveResult> {
  const batch = `${now.toISOString().replace(/[:.]/g, "-")}-${item}-${randomBytes(4).toString("hex")}`;
  const dir = join(trashDir(), batch);
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await chmod(trashDir(), DIR_MODE);
  const head = { item, createdAt: now.toISOString() };
  const intended = entries.map(strip);
  try {
    await writeManifest(dir, { ...head, status: "pending", moved: 0, entries: intended });
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw new Error(`machine: cleanup ${item}: nothing was moved: ${msg(err)}`, { cause: err });
  }
  const keepPending = (err: unknown) => console.warn(`machine: cleanup ${item}: batch ${batch} keeps its pending manifest (restore still finds every moved file): ${msg(err)}`);
  const moved: MoveEntry[] = [];
  const fails = new Map<string, number>();
  for (const [i, e] of entries.entries()) {
    const to = join(dir, "files", e.root, e.rel);
    try {
      await mkdir(dirname(to), { recursive: true, mode: DIR_MODE });
      const why = await e.recheck?.();
      if (why) fails.set(why === "gone" ? "ENOENT" : why, (fails.get(why === "gone" ? "ENOENT" : why) ?? 0) + 1);
      else {
        await rename(e.abs, to);
        moved.push(e);
      }
    } catch (err) {
      if (code(err) === "EXDEV") await rollBack(item, batch, dir, moved, rename);
      const c = code(err) ?? "error";
      fails.set(c, (fails.get(c) ?? 0) + 1);
    }
    if ((i + 1) % PROGRESS_EVERY === 0) await writeManifest(dir, { ...head, status: "pending", moved: moved.length, entries: intended }).catch(keepPending);
  }
  const gone = fails.get("ENOENT") ?? 0;
  const failed = [...fails.values()].reduce((a, b) => a + b, 0);
  if (fails.size) console.warn(`machine: cleanup ${item}: batch ${batch} skipped ${failed} entries (${[...fails].map(([c, n]) => `${c} ${n}`).join(", ")})`);
  const list = moved.map(strip);
  if (!list.length) await rm(dir, { recursive: true, force: true });
  else await writeManifest(dir, { ...head, status: "done", entries: list }).catch(keepPending);
  return { batch, moved: list, failed, gone };
}

async function batchDir(batch: string): Promise<string> {
  const dir = join(trashDir(), batch);
  const ok = BATCH_ID.test(batch) && (await lstat(dir).then((s) => s.isDirectory(), () => false));
  if (!ok) throw new CliError(`unknown trash batch ${batch}`, 1, "not_found");
  return dir;
}

/**
 * Puts a batch back. Every entry is re-checked for containment and moved without overwriting; one that can't go back
 * stays in the trash with a reason. A batch without a readable manifest is restored by walking its files/.
 */
async function restore(batch: string): Promise<RestoreResult> {
  return underLock(async () => {
    const dir = await batchDir(batch);
    const m = await readManifest(dir);
    const out = m ? await restoreFromManifest(dir, m) : await restoreByWalk(dir);
    if (out.kept) console.warn(`machine: trash restore ${batch}: kept ${out.kept} (${out.skipped.map((s) => `${s.reason} ${s.count}`).join(", ")})`);
    return { ...(await view()), ...out };
  });
}

/** Deletes one batch or all of them, for good. `keep`: "all" leaves the batches of that item alone. */
async function empty(batch: string | "all", keep?: TrashItemId): Promise<TrashView> {
  return underLock(async () => {
    const dirs = batch === "all" ? (await batches()).filter((b) => b.item !== keep).map((b) => b.dir) : [await batchDir(batch)];
    for (const d of dirs) await rm(d, { recursive: true, force: true });
    return view();
  });
}

/**
 * Removes batches older than TRASH_RETENTION_DAYS, never one that needs attention (no or broken manifest, or entries
 * that fail validation). Waits for the lock so many dashboards take turns. Returns how many it removed.
 */
async function purgeExpired(now = Date.now()): Promise<number> {
  return underLock(async () => {
    let n = 0;
    for (const b of await batches()) {
      if (b.createdMs + TRASH_RETENTION_DAYS * DAY_MS > now || (await attention(b))) continue;
      await rm(b.dir, { recursive: true, force: true });
      n++;
    }
    return n;
  }, true);
}

/** The trash API the machine routes use. */
export const trash = { view, restore, empty, purgeExpired };
