import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appDir, dbPath } from "../app.paths.ts";
import { nodesDir } from "../nodes/nodes.paths.ts";
import { peopleDbPath } from "../people/people.db.ts";
import { readJson, writeJson } from "../storage/json.file.ts";
import { tasksDir } from "../tasks/tasks.db.ts";
import { telegramDir } from "../telegram/telegram.db.ts";
import { sameFile } from "../update/update.local.ts";
import { compareVersions } from "../update/version.compare.ts";
import { exeSuffix, liveBinPath, liveInfo, probeVersion } from "./live.binary.ts";

// The one lasting copy of the program that was live before an upgrade, so going back needs no download
// (docs/plans/update-dialog-rollback-t2416.md, rules 1 and 2). `<live>.prev` cannot do this job: a run deletes it.

export interface PreviousInfo {
  version: string;
  /** Of the kept file; null: no file could be kept, going back downloads that release. */
  sha256: string | null;
  keptAt: string;
  /** `PRAGMA user_version` of each database (by file name) before the newer version touched it. */
  data: Record<string, number>;
}

const EXEC_MODE = 0o755;
const DIR_MODE = 0o700;

export const previousBinPath = () => join(appDir(), "bin", "previous", `claude-manager${exeSuffix()}`);
export const previousInfoPath = () => join(appDir(), "bin", "previous.json");

const dataFiles = () => [
  dbPath(),
  join(tasksDir(), "tasks.db"),
  join(nodesDir(), "nodes.db"),
  join(telegramDir(), "telegram.db"),
  join(telegramDir(), "history.db"),
  peopleDbPath(),
];

const sha256Of = async (path: string) => new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");

/** The schema number of every database that exists and can be read; one that cannot is left out. */
export function readDataVersions(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const path of dataFiles()) {
    if (!existsSync(path)) continue;
    try {
      const db = new Database(path, { readonly: true });
      try {
        out[basename(path)] = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
      } finally {
        db.close();
      }
    } catch (err) {
      console.error(`update: could not read the schema number of ${path}: ${(err as Error).message}`);
    }
  }
  return out;
}

/** What is recorded about the earlier version; undefined when nothing (or nothing readable) is. */
export async function readPrevious(): Promise<PreviousInfo | undefined> {
  try {
    const info = await readJson<PreviousInfo>(previousInfoPath());
    if (!info) return undefined;
    compareVersions(info.version, info.version); // throws for anything that is not x.y.z
    return { ...info, data: info.data ?? {} };
  } catch (err) {
    console.error(`update: ignoring unreadable ${previousInfoPath()}: ${(err as Error).message}`);
    return undefined;
  }
}

/** Cheap answer for the page: a file was kept and is still there. Going back checks its content (`keptValid`). */
export const keptReady = (info: PreviousInfo): boolean => info.sha256 !== null && existsSync(previousBinPath());

/** True when the kept file is the recorded one and runs as that version. */
export async function keptValid(info: PreviousInfo): Promise<boolean> {
  if (!keptReady(info)) return false;
  try {
    return (await sha256Of(previousBinPath())) === info.sha256 && (await probeVersion(previousBinPath())) === info.version;
  } catch (err) {
    console.error(`update: the kept copy of ${info.version} at ${previousBinPath()} is not usable: ${(err as Error).message}`);
    return false;
  }
}

/** Copies `from` to the kept place through a temp file, when it really is `version`; returns its sha256. */
async function keepFile(from: string, version: string): Promise<string> {
  const to = previousBinPath();
  const tmp = `${to}.${process.pid}.tmp${exeSuffix()}`;
  mkdirSync(dirname(to), { recursive: true, mode: DIR_MODE });
  try {
    copyFileSync(from, tmp);
    chmodSync(tmp, EXEC_MODE);
    const found = await probeVersion(tmp);
    if (found !== version) throw new Error(`it is ${found}, not ${version}`);
    const sha256 = await sha256Of(tmp);
    renameSync(tmp, to);
    return sha256;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Called by `promoteBinary` before live.json is overwritten: when `version` is higher than the live one, records the live
 * one and keeps its program. Never throws: keeping it must not fail an update.
 */
export async function keepPreviousVersion(src: string, version: string): Promise<void> {
  try {
    const info = await liveInfo();
    if (!info || compareVersions(version, info.version) <= 0) return;
    const live = liveBinPath();
    // Installed in place: the old program is what the swap left at `.prev`. Copied, never moved: an older helper needs it.
    const from = sameFile(src, live) ? `${live}.prev` : live;
    let sha256: string | null = null;
    try {
      sha256 = await keepFile(from, info.version);
    } catch (err) {
      console.error(`update: could not keep a copy of ${info.version} from ${from}; going back would download it: ${(err as Error).message}`);
      // Putting a newer version back after a failed going back finds the good copy already there.
      const old = await readPrevious();
      if (old?.version === info.version && keptReady(old)) sha256 = old.sha256;
    }
    if (sha256 === null) {
      try {
        rmSync(previousBinPath(), { force: true }); // an older version's file is of no use
      } catch (err) {
        console.error(`update: could not remove the old copy ${previousBinPath()}: ${(err as Error).message}`);
      }
    }
    const record: PreviousInfo = { version: info.version, sha256, keptAt: new Date().toISOString(), data: readDataVersions() };
    await writeJson(previousInfoPath(), record);
  } catch (err) {
    console.error(`update: could not record the version before ${version}: ${(err as Error).message}`);
  }
}
