import { chmod, lstat, mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Config, RoleOrigin } from "../config/config.store.ts";
import { assertBundlePath } from "../market/contract/contract.bundle.ts";
import { BUNDLE_MODES } from "../market/contract/contract.types.ts";
import { sha256Hex } from "../market/contract/contract.signature.ts";
import { readBlob } from "../market/market.cache.ts";
import { ownValue } from "../roles/roles.registry.ts";
import { type InstallRecord, loadManifest, saveManifest } from "./install.manifest.ts";
import type { FileOp } from "./install.target.ts";

// Agent Skill folders of hired market agents: ~/.claude/skills/<role>/ (design: PLAN/plan.agent-bundles.md). Bytes come from the
// content-addressed blob cache, are re-hashed, staged beside the target and swapped in by rename. A folder we didn't write is
// never replaced; one the owner edited is never overwritten here (the market flows decide keep/take).

type BundleFiles = NonNullable<RoleOrigin["files"]>;
/**
 * What install wrote for one role: the folder, the sha256 of each file as written (SKILL.md after the name rewrite, so not the
 * upstream sha), the file modes, and the upstream sha256 of each file (`src`, so an unchanged bundle needs no blob read).
 * `src` and `modes` are absent after `adoptBundle`: the next install then renders and compares.
 */
export interface BundleRecord { dir: string; files: Record<string, string>; modes?: Record<string, string>; src?: Record<string, string> }
type Rendered = Map<string, { bytes: Uint8Array; mode: string }>;
type BundleStep = { run?: () => Promise<unknown>; done: (rec: InstallRecord) => void };

export interface BundlePlan {
  ops: FileOp[];
  steps: BundleStep[];
  /** Every bundle the install now holds (written, unchanged or kept); absent = none. */
  record?: Record<string, BundleRecord>;
  /** Roles whose recorded folder was edited by hand and would have been changed: nothing written, the caller decides keep/take. */
  conflicts: string[];
  /** Roles whose folder was left as it is because a cached file is missing; the install goes on. */
  warnings: string[];
}

const skillsRoot = (settingsPath: string) => join(dirname(settingsPath), "skills");
const stagingRoot = (settingsPath: string) => join(dirname(settingsPath), ".cm-staging");
const exists = async (path: string) => (await lstat(path).catch(() => undefined)) !== undefined;

/** Rewrites only the front-matter `name:` line of SKILL.md to the local role name (the pristine upstream sha applies before this); line endings stay as they are. */
export function renameSkill(text: string, name: string): string {
  const m = /^(---(\r?\n))([\s\S]*?)(\r?\n---)/.exec(text);
  if (!m) return text;
  const head = /^name:.*$/m.test(m[3]!) ? m[3]!.replace(/^name:.*$/m, `name: ${name}`) : `name: ${name}${m[2]}${m[3]}`;
  return `${m[1]}${head}${m[4]}${text.slice(m[0].length)}`;
}

/** A file the install needs is not in the blob cache; the caller leaves the folder as it is. */
class MissingBlobError extends CliError {}

/** The files of `role` from the blob cache, each re-hashed and path-checked; SKILL.md carries the local name. */
async function render(name: string, files: BundleFiles): Promise<Rendered> {
  const out: Rendered = new Map();
  const at = (path: string) => `bundle of "${name}": ${path}`;
  for (const f of files) {
    try {
      assertBundlePath(f.path);
    } catch (err) {
      throw new CliError(`${at(f.path)} is refused: ${(err as Error).message}`, 1, "invalid");
    }
    if (!(BUNDLE_MODES as readonly string[]).includes(f.mode) || out.has(f.path)) throw new CliError(`${at(f.path)} has a bad mode or is listed twice`, 1, "invalid");
    const bytes = await readBlob(f.sha256);
    if (!bytes) throw new MissingBlobError(`${at(f.path)} is not in the cache (or no longer matches ${f.sha256}); run "claude-manager market update <name>" to fetch it again, or open its .agent file again`, 1, "invalid");
    const text = f.path === "SKILL.md" ? renameSkill(new TextDecoder().decode(bytes), name) : undefined;
    out.set(f.path, { bytes: text === undefined ? bytes : new TextEncoder().encode(text), mode: f.mode });
  }
  if (!out.has("SKILL.md")) throw new CliError(`bundle of "${name}" has no SKILL.md`, 1, "invalid");
  return out;
}

const shas = (r: Rendered) => Object.fromEntries([...r].map(([p, f]) => [p, sha256Hex(f.bytes)]));
const srcOf = (files: BundleFiles) => Object.fromEntries(files.map((f) => [f.path, f.sha256]));
const modesOf = (files: BundleFiles) => Object.fromEntries(files.map((f) => [f.path, f.mode]));

/** sha256 of every file under `dir` by relative path; undefined when anything there is not a regular file (a link, a device). */
async function scan(dir: string, rel = ""): Promise<Record<string, string> | undefined> {
  const out: Record<string, string> = {};
  for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const sub = await scan(dir, path);
      if (!sub) return undefined;
      Object.assign(out, sub);
    } else if (e.isFile()) out[path] = sha256Hex(new Uint8Array(await Bun.file(join(dir, path)).arrayBuffer()));
    else return undefined;
  }
  return out;
}

/** True when `dir` is gone from `files` (path -> sha256): a file changed, missing or added, or a link/other entry is there. */
async function editedAt(dir: string, files: Record<string, string>): Promise<boolean> {
  const st = await lstat(dir).catch(() => undefined);
  if (!st?.isDirectory()) return true;
  const now = await scan(dir);
  return !now || !Bun.deepEquals(now, files);
}

/** True when the folder is gone from what we wrote: a file changed, missing or added, or a link/other entry is there. */
export const isBundleEdited = (rec: BundleRecord): Promise<boolean> => editedAt(rec.dir, rec.files);

/**
 * Takes the folder as it is now (an owner decision to replace or remove it, after its backup) as the recorded state, so the
 * install that follows swaps or removes it like any untouched folder: nothing is deleted before that step succeeds.
 */
export async function adoptBundle(name: string): Promise<void> {
  const manifest = await loadManifest();
  for (const rec of Object.values(manifest.installs)) {
    const b = rec.bundles?.[name];
    const now = b && (await lstat(b.dir).catch(() => undefined))?.isDirectory() ? await scan(b.dir) : undefined;
    if (!b) continue;
    if (!now) throw new CliError(`the skill folder of "${name}" (${b.dir}) holds a link or other special entry; move it away first`, 1, "conflict");
    rec.bundles![name] = { dir: b.dir, files: now };
  }
  await saveManifest(manifest);
}

/**
 * Writes `files` into a fresh staging folder, then swaps it for `dest`; before the swap a failure changes nothing, after it the old folder is put back.
 * The folder being replaced must still be the one `was` recorded (checked after it is moved aside): an edited or foreign one is put back untouched and nothing is replaced.
 */
async function swapIn(settingsPath: string, dest: string, files: Rendered, was: BundleRecord | undefined): Promise<void> {
  const stage = join(stagingRoot(settingsPath), crypto.randomUUID());
  try {
    for (const [path, f] of files) {
      const target = join(stage, "new", path);
      await mkdir(dirname(target), { recursive: true });
      await Bun.write(target, f.bytes);
      if (process.platform !== "win32") await chmod(target, f.mode === "0755" ? 0o755 : 0o644);
    }
    await mkdir(dirname(dest), { recursive: true });
    const old = join(stage, "old");
    const had = await exists(dest);
    if (had) {
      if (!was) throw new CliError(`${dest} appeared and isn't managed by claude-manager; left as it is`, 1, "conflict");
      await rename(dest, old);
      if (await editedAt(old, was.files)) {
        await rename(old, dest);
        throw new CliError(`${dest} was changed while the install ran; left as it is`, 1, "conflict");
      }
    }
    try {
      await rename(join(stage, "new"), dest);
    } catch (err) {
      if (had) await rename(old, dest);
      throw err;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
    await rmdir(stagingRoot(settingsPath)).catch(() => undefined); // only when empty; otherwise another install is staging
  }
}

/** Plans the skill folders of every enabled role whose origin carries files, and the removal of the ones no longer wanted. */
export async function planBundles(settingsPath: string, config: Config, roleNames: string[], prior: Record<string, BundleRecord> | undefined): Promise<BundlePlan> {
  const plan: BundlePlan = { ops: [], steps: [], conflicts: [], warnings: [] };
  const record: Record<string, BundleRecord> = {};
  for (const name of roleNames) {
    const files = ownValue(config.customRoles, name)?.origin?.files;
    if (!files?.length) continue;
    const dest = join(skillsRoot(settingsPath), name);
    const [src, modes] = [srcOf(files), modesOf(files)];
    const was = prior?.[name];
    const occupied = await lstat(dest).catch(() => undefined);
    if (occupied && !was) {
      throw new CliError(`${dest} already exists and isn't managed by claude-manager; hire this agent under another name with --as <name>`, 1, "conflict");
    }
    const done = (r: InstallRecord) => void ((r.bundles ??= {})[name] = record[name]!);
    const edited = was && occupied ? await isBundleEdited(was) : false;
    // The folder is what we wrote and the files are the recorded ones: nothing to write, so no blob is read.
    if (was && occupied && !edited && Bun.deepEquals(was.src, src) && Bun.deepEquals(was.modes, modes)) {
      record[name] = was;
      plan.ops.push({ path: dest, op: "unchanged" });
      plan.steps.push({ done });
      continue;
    }
    let rendered: Rendered;
    try {
      rendered = await render(name, files);
    } catch (err) {
      if (!(err instanceof MissingBlobError)) throw err;
      plan.warnings.push(`skill folder of "${name}" left as it is: ${err.message}`);
      if (was) record[name] = was;
      plan.ops.push({ path: dest, op: "unchanged" });
      plan.steps.push({ done: (r) => void (was ? ((r.bundles ??= {})[name] = was) : undefined) });
      continue;
    }
    const next: BundleRecord = { dir: dest, files: shas(rendered), modes, src };
    if (edited) {
      record[name] = was!;
      plan.ops.push({ path: dest, op: "keep-modified" });
      if (!Bun.deepEquals(was!.files, next.files)) plan.conflicts.push(name);
      plan.steps.push({ done });
    } else if (was && occupied && Bun.deepEquals(was.files, next.files) && Bun.deepEquals(was.modes, modes)) {
      record[name] = next;
      plan.ops.push({ path: dest, op: "unchanged" });
      plan.steps.push({ done });
    } else {
      record[name] = next;
      plan.ops.push({ path: dest, op: was ? "update" : "create" });
      plan.steps.push({ run: () => swapIn(settingsPath, dest, rendered, was), done });
    }
  }
  for (const [name, was] of Object.entries(prior ?? {})) {
    if (record[name]) continue;
    const gone = await planRemoveBundle(name, was);
    if (gone) plan.ops.push(gone.op);
    plan.steps.push({ run: gone?.write, done: (r) => void delete r.bundles?.[name] });
  }
  if (Object.keys(record).length) plan.record = record;
  return plan;
}

/** Removes the recorded folder; one the owner edited is kept (and so is any link or unknown entry). */
export async function planRemoveBundle(name: string, rec: BundleRecord): Promise<{ op: FileOp; write?: () => Promise<void> } | undefined> {
  if (!(await exists(rec.dir))) return undefined;
  if (await isBundleEdited(rec)) return { op: { path: rec.dir, op: "keep-modified" } };
  return { op: { path: rec.dir, op: "remove" }, write: () => rm(rec.dir, { recursive: true }).catch((err: Error) => { throw new Error(`remove skill folder of "${name}" (${rec.dir}): ${err.message}`, { cause: err }); }) };
}
