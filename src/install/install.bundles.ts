import { chmod, lstat, mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Config, RoleOrigin } from "../config/config.store.ts";
import { assertBundlePath } from "../market/contract/contract.bundle.ts";
import { BUNDLE_MODES } from "../market/contract/contract.types.ts";
import { sha256Hex } from "../market/contract/contract.signature.ts";
import { readBlob } from "../market/market.cache.ts";
import { ownValue } from "../roles/roles.registry.ts";
import type { InstallRecord } from "./install.manifest.ts";
import type { FileOp } from "./install.target.ts";

// Agent Skill folders of hired market agents: ~/.claude/skills/<role>/ (PLAN: SCH/05-bundles-design.md). Bytes come from the
// content-addressed blob cache, are re-hashed, staged beside the target and swapped in by rename. A folder we didn't write is
// never replaced; one the owner edited is never overwritten here (the market flows decide keep/take).

type BundleFiles = NonNullable<RoleOrigin["files"]>;
/** What install wrote for one role: the folder and the sha256 of each file as written (SKILL.md after the name rewrite, so not the upstream sha). */
export interface BundleRecord { dir: string; files: Record<string, string> }
type Rendered = Map<string, { bytes: Uint8Array; mode: string }>;
type BundleStep = { run?: () => Promise<unknown>; done: (rec: InstallRecord) => void };

export interface BundlePlan {
  ops: FileOp[];
  steps: BundleStep[];
  /** Every bundle the install now holds (written, unchanged or kept); absent = none. */
  record?: Record<string, BundleRecord>;
  /** Roles whose recorded folder was edited by hand and would have been changed: nothing written, the caller decides keep/take. */
  conflicts: string[];
}

const skillsRoot = (settingsPath: string) => join(dirname(settingsPath), "skills");
const stagingRoot = (settingsPath: string) => join(dirname(settingsPath), ".cm-staging");
const exists = async (path: string) => (await lstat(path).catch(() => undefined)) !== undefined;

/** Rewrites only the front-matter `name:` of SKILL.md to the local role name (the pristine upstream sha applies before this). */
export function renameSkill(text: string, name: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return text;
  const head = /^name:.*$/m.test(m[1]!) ? m[1]!.replace(/^name:.*$/m, `name: ${name}`) : `name: ${name}\n${m[1]}`;
  return `---\n${head}\n---${text.slice(m[0].length)}`;
}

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
    if (!bytes) throw new CliError(`${at(f.path)} is not in the market cache (or no longer matches ${f.sha256}); fetch the agent again`, 1, "invalid");
    const text = f.path === "SKILL.md" ? renameSkill(new TextDecoder().decode(bytes), name) : undefined;
    out.set(f.path, { bytes: text === undefined ? bytes : new TextEncoder().encode(text), mode: f.mode });
  }
  if (!out.has("SKILL.md")) throw new CliError(`bundle of "${name}" has no SKILL.md`, 1, "invalid");
  return out;
}

const shas = (r: Rendered) => Object.fromEntries([...r].map(([p, f]) => [p, sha256Hex(f.bytes)]));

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

/** True when the folder is gone from what we wrote: a file changed, missing or added, or a link/other entry is there. */
export async function isBundleEdited(rec: BundleRecord): Promise<boolean> {
  const st = await lstat(rec.dir).catch(() => undefined);
  if (!st?.isDirectory()) return true;
  const now = await scan(rec.dir);
  return !now || !Bun.deepEquals(now, rec.files);
}

/** Writes `files` into a fresh staging folder, then swaps it for `dest`; before the swap a failure changes nothing, after it the old folder is put back. */
async function swapIn(settingsPath: string, dest: string, files: Rendered): Promise<void> {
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
    if (had) await rename(dest, old);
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
  const plan: BundlePlan = { ops: [], steps: [], conflicts: [] };
  const record: Record<string, BundleRecord> = {};
  for (const name of roleNames) {
    const files = ownValue(config.customRoles, name)?.origin?.files;
    if (!files?.length) continue;
    const dest = join(skillsRoot(settingsPath), name);
    const rendered = await render(name, files);
    const next: BundleRecord = { dir: dest, files: shas(rendered) };
    const was = prior?.[name];
    const occupied = await lstat(dest).catch(() => undefined);
    if (occupied && !was) {
      throw new CliError(`${dest} already exists and isn't managed by claude-manager; hire this agent under another name with --as <name>`, 1, "conflict");
    }
    const done = (r: InstallRecord) => void ((r.bundles ??= {})[name] = record[name]!);
    if (was && occupied && (await isBundleEdited(was))) {
      record[name] = was;
      plan.ops.push({ path: dest, op: "keep-modified" });
      if (!Bun.deepEquals(was.files, next.files)) plan.conflicts.push(name);
      plan.steps.push({ done });
    } else if (was && occupied && Bun.deepEquals(was.files, next.files)) {
      record[name] = next;
      plan.ops.push({ path: dest, op: "unchanged" });
      plan.steps.push({ done });
    } else {
      record[name] = next;
      plan.ops.push({ path: dest, op: was ? "update" : "create" });
      plan.steps.push({ run: async () => swapIn(settingsPath, dest, await render(name, files)), done });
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
