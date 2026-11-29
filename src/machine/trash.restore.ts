import { link, lutimes, mkdir, readdir, realpath, rename, rm, unlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { checkEntry, code, lstatOrNull, msg, rootDir, TRASH_ROOTS, writeManifest, type Manifest, type TrashRoot } from "./trash.manifest.ts";

/** How a restore went: entries put back, entries left in the trash, and why they stayed. */
export interface RestoreOutcome { restored: number; kept: number; skipped: { reason: string; count: number }[] }

/**
 * Creates `root/rel`'s missing parents, one component at a time, only inside the root; returns why it refused, or
 * null. A symlinked or non-folder component is refused, and the parent's realpath must sit inside the root's.
 */
async function safeParent(root: TrashRoot, rel: string): Promise<string | null> {
  const base = rootDir(root);
  await mkdir(base, { recursive: true });
  const rootReal = await realpath(base);
  let cur = base;
  for (const part of dirname(rel).split(sep).filter((p) => p !== "" && p !== ".")) {
    cur = join(cur, part);
    const st = await lstatOrNull(cur);
    if (!st) await mkdir(cur);
    else if (st.isSymbolicLink()) return "symlinked parent";
    else if (!st.isDirectory()) return "parent is not a folder";
  }
  const real = await realpath(cur);
  return real === rootReal || real.startsWith(rootReal + sep) ? null : "outside its root";
}

// ponytail: "absent, then rename" leaves a tiny window in which a path created between the check and the rename is
// replaced (rename overwrites a file or an empty dir). Closing it needs renameat2(RENAME_NOREPLACE) / renamex_np
// (RENAME_EXCL), which Bun doesn't expose. Files avoid it with link(), which never overwrites.
async function renameIfAbsent(from: string, to: string): Promise<string | null> {
  if (await lstatOrNull(to)) return "path taken";
  await rename(from, to);
  return null;
}

/** Moves `from` to `to` without ever replacing an existing path; null when moved, else why it stayed. */
async function moveBack(from: string, to: string): Promise<string | null> {
  if (!(await lstatOrNull(from))?.isFile()) return renameIfAbsent(from, to);
  try {
    await link(from, to);
  } catch (err) {
    if (code(err) === "EEXIST") return "path taken";
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EMLINK"].includes(code(err) ?? "")) throw err;
    return renameIfAbsent(from, to); // a filesystem without hard links
  }
  await unlink(from).catch((err: unknown) => console.warn(`machine: restored ${to} but left its trash copy ${from}: ${msg(err)}`));
  return null;
}

/**
 * A restored entry keeps its old mtime, and Claude Code's own cleanupPeriodDays sweep deletes old transcripts for good,
 * so a restore would hand them straight back to that sweep. Every restored path gets mtime/atime = now (lutimes, so a
 * symlink's target is never touched and a symlinked dir is never walked into); contents stay byte for byte.
 */
async function touchTree(path: string, now: Date): Promise<void> {
  await lutimes(path, now, now);
  const st = await lstatOrNull(path);
  if (!st?.isDirectory()) return;
  for (const name of await readdir(path)) await touchTree(join(path, name), now);
}

/** Puts one trashed path back at `root/rel`; null when restored, else why it stays in the trash. */
async function restoreOne(from: string, root: TrashRoot, rel: string, now: Date): Promise<string | null> {
  const to = join(rootDir(root), rel);
  try {
    const why = (await safeParent(root, rel)) ?? (await moveBack(from, to));
    if (why) return why;
  } catch (err) {
    return `could not move (${code(err) ?? msg(err)})`;
  }
  await touchTree(to, now).catch((err: unknown) => console.warn(`machine: restored ${to}; could not reset its mtime: ${msg(err)}`));
  return null;
}

function tracker() {
  const skipped = new Map<string, number>();
  const out = { restored: 0, kept: 0 };
  return {
    ok: () => void out.restored++,
    keep: (reason: string) => (out.kept++, skipped.set(reason, (skipped.get(reason) ?? 0) + 1)),
    done: (): RestoreOutcome => ({ ...out, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) }),
  };
}

/**
 * Restores a batch from its manifest. Entries are handled one by one: a failure keeps only that entry, and the manifest
 * is rewritten to list just what stayed. An entry not under files/ (a pending batch that never moved it) is dropped.
 */
export async function restoreFromManifest(dir: string, m: Manifest, now = new Date()): Promise<RestoreOutcome> {
  const t = tracker();
  const kept: unknown[] = [];
  for (const raw of m.entries) {
    const e = checkEntry(raw);
    if (typeof e === "string") { kept.push(raw); t.keep(e); continue; }
    const from = join(dir, "files", e.root, e.rel);
    if (!(await lstatOrNull(from))) continue; // never moved (a pending batch), or already gone
    const why = await restoreOne(from, e.root, e.rel, now);
    if (why) { kept.push(raw); t.keep(why); } else t.ok();
  }
  if (kept.length) await writeManifest(dir, { ...m, status: "done", entries: kept });
  else await rm(dir, { recursive: true, force: true });
  return t.done();
}

/**
 * Restores a batch whose manifest is missing or broken by walking files/<root>/: a path whose original is absent goes
 * back whole; a folder that exists in both is merged into; anything else stays. The batch goes once it is empty.
 */
export async function restoreByWalk(dir: string, now = new Date()): Promise<RestoreOutcome> {
  const t = tracker();
  const walk = async (root: TrashRoot, rel: string): Promise<void> => {
    const here = join(dir, "files", root, rel);
    const names = await readdir(here, { withFileTypes: true }).catch((err: unknown) => (code(err) === "ENOENT" ? [] : Promise.reject(err)));
    for (const d of names) {
      const r = rel ? join(rel, d.name) : d.name;
      const target = await lstatOrNull(join(rootDir(root), r));
      if (target?.isDirectory() && d.isDirectory()) { await walk(root, r); continue; }
      const why = await restoreOne(join(here, d.name), root, r, now);
      if (why) t.keep(why);
      else t.ok();
    }
  };
  for (const root of TRASH_ROOTS) await walk(root, "");
  const out = t.done();
  if (!out.kept) await rm(dir, { recursive: true, force: true });
  return out;
}
