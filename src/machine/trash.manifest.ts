import { lstat, readdir, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { appDir, claudeDir, pluginsRoot } from "../app.paths.ts";
import type { TrashBatch, TrashItemId, TrashView } from "../server/machine.types.ts";

// The cleanup trash layout (PLAN/18 §7.2): appDir()/trash/<iso>-<item>-<rand8>/{manifest.json, files/<root>/<rel>}.

/** Days a trash batch is kept before purgeExpired removes it. */
export const TRASH_RETENTION_DAYS = 7;
export const DAY_MS = 86_400_000;
export const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
// <ISO time with ":" and "." as "-">-<item>-<rand8>; the fixed-width time keeps the item recoverable from the name.
export const BATCH_ID = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-([a-z-]+)-[0-9a-f]{8}$/;

/** The roots a trashed entry is relative to; re-resolved on restore, so a moved HOME still restores. */
export type TrashRoot = "claude" | "plugins" | "cm";
export const TRASH_ROOTS: readonly TrashRoot[] = ["claude", "plugins", "cm"];
export const rootDir = (root: TrashRoot): string =>
  root === "claude" ? claudeDir() : root === "cm" ? appDir() : pluginsRoot();

/** One moved entry as manifest.json records it. */
export interface ManifestEntry { root: TrashRoot; rel: string; bytes: number }
/**
 * `pending` is written with every intended entry before the first move, so a crash mid-batch never strands a file:
 * while pending, an entry counts as moved only if its file exists under files/. `done` lists only what moved.
 * Entries stay `unknown` until checkEntry passes them, since the file is trusted no further than its shape.
 */
export interface Manifest { item: TrashItemId; createdAt: string; status?: "pending" | "done"; moved?: number; entries: unknown[] }

export const trashDir = () => join(appDir(), "trash");
export const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
export const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code;
/** null for ENOENT; any other error propagates. */
export const lstatOrNull = (p: string) => lstat(p).catch((err: unknown) => (code(err) === "ENOENT" ? null : Promise.reject(err)));

/** True when `rel` is a plain relative path below its root: no absolute path, no ".." segment, not the root itself. */
const safeRel = (rel: string) =>
  rel !== "" && !isAbsolute(rel) && !rel.split(/[\\/]/).includes("..") && normalize(rel) !== "." && !rel.includes("\0");

/** The entry, or why it can't be trusted (it then stays in the trash). */
export function checkEntry(raw: unknown): ManifestEntry | string {
  const e = raw as Record<string, unknown> | null;
  if (!e || typeof e !== "object") return "malformed entry";
  if (!TRASH_ROOTS.includes(e.root as TrashRoot)) return "unknown root";
  if (typeof e.rel !== "string" || !safeRel(e.rel)) return "unsafe path";
  if (typeof e.bytes !== "number" || !Number.isFinite(e.bytes)) return "malformed entry";
  return { root: e.root as TrashRoot, rel: e.rel, bytes: e.bytes };
}

/** The manifest, or null when it is missing or broken (that batch then needs attention and is never auto-purged). */
export async function readManifest(dir: string): Promise<Manifest | null> {
  let v: Partial<Manifest> | null;
  try {
    v = JSON.parse(await Bun.file(join(dir, "manifest.json")).text()) as Partial<Manifest> | null;
  } catch (err) {
    if (code(err) === "ENOENT" || err instanceof SyntaxError) return null;
    throw new Error(`machine: read trash manifest in ${dir}: ${msg(err)}`, { cause: err });
  }
  const ok = v && typeof v.item === "string" && typeof v.createdAt === "string" && Number.isFinite(Date.parse(v.createdAt)) && Array.isArray(v.entries);
  return ok ? (v as Manifest) : null;
}

/** Test seam: the write a full disk fails. */
export const manifestIo = { writeFile };

/** Atomic replace through `<manifest>.tmp`; a failed write leaves the previous manifest as it was. */
export async function writeManifest(dir: string, m: Manifest): Promise<void> {
  const path = join(dir, "manifest.json");
  try {
    await manifestIo.writeFile(`${path}.tmp`, `${JSON.stringify(m)}\n`, { mode: FILE_MODE });
    await rename(`${path}.tmp`, path);
  } catch (err) {
    await rm(`${path}.tmp`, { force: true });
    throw new Error(`machine: write trash manifest ${path}: ${msg(err)}`, { cause: err });
  }
}

export interface BatchInfo { id: string; dir: string; item: TrashItemId; m: Manifest | null; createdMs: number }

/** Batch dirs, newest first; one that vanishes while being read is skipped. */
export async function batches(): Promise<BatchInfo[]> {
  let names: string[];
  try {
    names = await readdir(trashDir());
  } catch (err) {
    if (code(err) === "ENOENT") return [];
    throw new Error(`list trash ${trashDir()}: ${msg(err)}`, { cause: err });
  }
  const out: BatchInfo[] = [];
  for (const id of names.filter((n) => BATCH_ID.test(n))) {
    const dir = join(trashDir(), id);
    const st = await lstatOrNull(dir);
    if (!st?.isDirectory()) continue;
    const m = await readManifest(dir);
    const item = (m?.item ?? BATCH_ID.exec(id)![1]) as TrashItemId;
    out.push({ id, dir, item, m, createdMs: m ? Date.parse(m.createdAt) : st.mtimeMs });
  }
  return out.sort((a, b) => b.createdMs - a.createdMs);
}

/** What a batch holds now: valid entries still in the trash (pending ones only if their file is there) and bad ones. */
export async function tally(dir: string, m: Manifest): Promise<{ entries: ManifestEntry[]; bad: number }> {
  const entries: ManifestEntry[] = [];
  let bad = 0;
  for (const raw of m.entries) {
    const e = checkEntry(raw);
    if (typeof e === "string") bad++;
    else if (m.status !== "pending" || (await lstatOrNull(join(dir, "files", e.root, e.rel)))) entries.push(e);
  }
  return { entries, bad };
}

/** Why the 7-day purge must leave this batch for a person, or undefined when it may purge it. */
export async function attention(b: BatchInfo): Promise<string | undefined> {
  if (!b.m) return "Needs attention: no readable manifest. Restore puts back what is under files/; it is never purged automatically.";
  const { bad } = await tally(b.dir, b.m);
  return bad ? `Needs attention: ${bad} entries failed validation and stay in the trash; it is never purged automatically.` : undefined;
}

export async function view(): Promise<TrashView> {
  const list: TrashBatch[] = [];
  for (const b of await batches()) {
    const t = b.m ? await tally(b.dir, b.m) : { entries: [], bad: 0 };
    const note = await attention(b);
    list.push({
      id: b.id, item: b.item, createdAt: new Date(b.createdMs).toISOString(),
      expiresAt: new Date(b.createdMs + TRASH_RETENTION_DAYS * DAY_MS).toISOString(), count: t.entries.length + t.bad,
      bytes: t.entries.reduce((s, e) => s + e.bytes, 0), restorable: b.m !== null, ...(note ? { attention: note } : {}),
    });
  }
  return { batches: list, totalBytes: list.reduce((s, b) => s + b.bytes, 0), retentionDays: TRASH_RETENTION_DAYS };
}
