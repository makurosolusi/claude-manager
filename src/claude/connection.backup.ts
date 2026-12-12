import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { ensureSecretDir, writeSecretFile } from "./connection.file.ts";

// The last CONNECTION_BACKUPS versions of the connection list, written before every owner change or restore, so a bad
// write (by anyone) can be undone from Settings › Claude › Connections. Files hold tokens: 0600 in a 0700 folder.

/** How many earlier versions are kept. */
export const CONNECTION_BACKUPS = 5;
/** `<compact ISO>-<8 hex>.json`; anything else in the folder is ignored and never opened by id. */
const BACKUP_RE = /^(\d{8}T\d{9}Z)-([0-9a-f]{8})\.json$/;
const RAND_HEX = 8;

export const backupsDir = (): string => join(appDir(), "claude-connection.backups");

export interface BackupFile { id: string; at: string; text: string }

/** "20261212T101500123Z" from an ISO time; sorts like the time. */
const compact = (iso: string) => iso.replace(/[-:.]/g, "");
/** The ISO time back from a backup id. */
function atOf(id: string): string {
  const s = BACKUP_RE.exec(`${id}.json`)![1]!;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.${s.slice(15, 18)}Z`;
}

/** Backup ids, newest first. */
function ids(): string[] {
  let names: string[];
  try {
    names = readdirSync(backupsDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list ${backupsDir()}: ${(err as Error).message}`, { cause: err });
  }
  return names.filter((n) => BACKUP_RE.test(n)).map((n) => n.slice(0, -".json".length)).sort().reverse();
}

/** Saves `text` (the list file as it is now, any version) as the newest backup and drops all but the last CONNECTION_BACKUPS. */
export function backupConnectionText(text: string, now = new Date()): string {
  const dir = backupsDir();
  ensureSecretDir(dir);
  const newest = ids()[0];
  // Ids sort by time: a write in the same millisecond as the newest backup takes the next one, so order stays exact.
  const t = newest ? Math.max(now.getTime(), Date.parse(atOf(newest)) + 1) : now.getTime();
  const id = `${compact(new Date(t).toISOString())}-${crypto.randomUUID().replace(/-/g, "").slice(0, RAND_HEX)}`;
  writeSecretFile(join(dir, `${id}.json`), text);
  for (const old of ids().slice(CONNECTION_BACKUPS)) rmSync(join(dir, `${old}.json`), { force: true });
  return id;
}

/** Every kept backup with its text, newest first. */
export function listBackupFiles(): BackupFile[] {
  return ids().map((id) => ({ id, at: atOf(id), text: readBackupText(id) }));
}

/** The text of backup `id`; 404 for an unknown or malformed id (never a path outside the folder). */
export function readBackupText(id: unknown): string {
  if (typeof id !== "string" || !BACKUP_RE.test(`${id}.json`)) throw new CliError("id: expected a backup id from the backups list");
  const path = join(backupsDir(), `${id}.json`);
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new CliError(`backup ${id} not found; reload the list`, 1, "not_found");
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
}
