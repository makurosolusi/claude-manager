import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { walkSize } from "../machine/disk.walk.ts";
import { BATCH_ID, checkEntry, readManifest, writeManifest, type Manifest, type ManifestEntry } from "../machine/trash.manifest.ts";
import { restoreFromManifest } from "../machine/trash.restore.ts";
import { moveToTrash, trashDir, underLock, type MoveEntry } from "../machine/trash.store.ts";
import { PROFILE_TRASH_ITEM } from "../server/machine.types.ts";
import { PROFILE_NAME_RE, profileDir } from "./browser.paths.ts";
import { forgetProfilePermissions } from "./browser.permissions.ts";
import { inUse, META_FILE, readBack, readStore, withProfilesLock, writeStore } from "./browser.profiles.ts";
import { forgetSize, profileSizes } from "./browser.profiles.size.ts";
import { VIDEO_PROFILE } from "./browser.types.ts";

// Deleting a profile = moving it into the app's trash (7 days, restorable here or on the Machine page), never for good.
// Both directions hold the machine lock and then the profiles lock, always in that order.

export { PROFILE_TRASH_ITEM };
export const NO_SUCH_PROFILE = "no such profile";
export const PROFILE_IN_USE = "in use: close its browser first";
export const PANEL_PROFILE = "used by the video panel";
/** The longest name PROFILE_NAME_RE takes. */
const NAME_MAX = 32;

export interface TrashedProfiles { batch: string; moved: string[]; bytes: number; skipped: { name: string; reason: string }[] }

const locked = <T>(fn: () => Promise<T>) => underLock(() => withProfilesLock(fn), true);

/** `own`: also move the video panel's profile, which only an explicit delete of that one name does. */
export async function trashProfiles(names: readonly string[], { own = false, now = new Date() } = {}): Promise<TrashedProfiles> {
  const wanted = [...new Set(names)].map((name) => ({ name, dir: profileDir(name) }));
  // Measured before the locks: a walk over a large profile takes seconds.
  const sizes = profileSizes();
  for (const w of wanted) if (!sizes.has(w.name)) sizes.set(w.name, (await walkSize(w.dir)).bytes);
  return locked(async () => {
    const skipped: TrashedProfiles["skipped"] = [];
    const entries: (MoveEntry & { name: string })[] = [];
    readBack(wanted.map((w) => w.name));
    const s = readStore();
    for (const { name, dir } of wanted) {
      const meta = s.profiles[name];
      const reason = name === VIDEO_PROFILE && !own ? PANEL_PROFILE : !meta && !existsSync(dir) ? NO_SUCH_PROFILE : inUse(s, name) ? PROFILE_IN_USE : null;
      if (reason) {
        skipped.push({ name, reason });
        continue;
      }
      mkdirSync(dir, { recursive: true }); // a profile noted but never used still has something to move and restore
      if (meta) writeFileSync(join(dir, META_FILE), `${JSON.stringify({ note: meta.note, createdAt: meta.createdAt, lastLoginAt: meta.lastLoginAt, lastUsedAt: meta.lastUsedAt, ownerUsedAt: meta.ownerUsedAt, ownerTracked: meta.ownerTracked })}\n`, { mode: 0o600 });
      entries.push({ name, root: "cm", rel: relative(appDir(), dir), abs: dir, bytes: sizes.get(name)! });
    }
    if (!entries.length) return { batch: "", moved: [], bytes: 0, skipped };
    const result = await moveToTrash(PROFILE_TRASH_ITEM, entries, now);
    const movedRel = new Set(result.moved.map((m) => m.rel));
    const moved: string[] = [];
    for (const e of entries) {
      if (movedRel.has(e.rel)) {
        moved.push(e.name);
        delete s.profiles[e.name];
      } else {
        rmSync(join(e.abs, META_FILE), { force: true });
        skipped.push({ name: e.name, reason: "could not be moved to the Trash" });
      }
    }
    writeStore(s);
    for (const name of moved) {
      forgetProfilePermissions(name);
      forgetSize(name);
    }
    return { batch: moved.length ? result.batch : "", moved, bytes: result.moved.reduce((n, m) => n + m.bytes, 0), skipped };
  });
}

export interface RestoredProfiles {
  /** Names now back, renamed ones under their new name. */
  restored: string[];
  renamed: { from: string; to: string }[];
  /** Names still in the trash. */
  kept: string[];
  /** Why they stayed; absent when nothing did. */
  skipped?: { reason: string; count: number }[];
}

/** `work` -> `work-restored`, `work-restored-2`, ..., cut so it stays a valid profile name. */
function freeName(name: string, taken: (n: string) => boolean): string {
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "-restored" : `-restored-${i}`;
    const candidate = `${name.slice(0, NAME_MAX - suffix.length)}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Gives each entry whose name is in use again a free one, inside the batch, so restoring never overwrites or strands it. */
async function renameTaken(dir: string, manifest: Manifest): Promise<{ name: string; from: string }[]> {
  const s = readStore();
  const inBatch = new Set<string>();
  const found = manifest.entries.flatMap((raw) => {
    const e = checkEntry(raw);
    const name = typeof e === "string" ? "" : basename(e.rel);
    if (typeof e === "string" || !PROFILE_NAME_RE.test(name)) return [];
    inBatch.add(name);
    return [{ raw: raw as ManifestEntry, e, name }];
  });
  const taken = (n: string) => !!s.profiles[n] || existsSync(profileDir(n));
  const out: { name: string; from: string }[] = [];
  for (const { raw, e, name } of found) {
    const source = join(dir, "files", e.root, e.rel);
    if (!taken(name) || !existsSync(source)) {
      out.push({ name, from: name });
      continue;
    }
    const to = freeName(name, (n) => taken(n) || inBatch.has(n));
    inBatch.add(to);
    const target = join(dirname(source), to);
    renameSync(source, target);
    raw.rel = join(dirname(e.rel), to);
    try {
      await writeManifest(dir, manifest);
    } catch (err) {
      renameSync(target, source);
      throw new Error(`restore browser profile ${name} as ${to}: ${(err as Error).message}`, { cause: err });
    }
    out.push({ name: to, from: name });
  }
  return out;
}

/** Puts a batch of profiles back. A name in use again comes back as `<name>-restored`: nothing is overwritten. */
export async function restoreProfiles(batch: string): Promise<RestoredProfiles> {
  if (!BATCH_ID.test(batch) || BATCH_ID.exec(batch)![1] !== PROFILE_TRASH_ITEM) throw new CliError(`not a browser profiles trash batch: ${batch}`, 1, "invalid");
  return locked(async () => {
    const dir = join(trashDir(), batch);
    const manifest = await readManifest(dir);
    if (!manifest) throw new CliError(`unknown trash batch ${batch}`, 1, "not_found");
    const entries = await renameTaken(dir, manifest);
    const gone = entries.filter((n) => !existsSync(profileDir(n.name)));
    const { skipped } = await restoreFromManifest(dir, manifest);
    const back = gone.filter((n) => existsSync(profileDir(n.name)));
    const restored = back.map((n) => n.name);
    readBack(restored);
    return {
      restored,
      renamed: back.filter((n) => n.name !== n.from).map((n) => ({ from: n.from, to: n.name })),
      kept: entries.filter((n) => !restored.includes(n.name)).map((n) => n.from),
      ...(skipped.length && { skipped }),
    };
  });
}
