// Where a running speech engine says how to reach it: one small file, readable by the owner only.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../../app.paths.ts";

export interface EngineRecord {
  pid: number;
  port: number;
  token: string;
  /** The version of the program that started it. */
  version: string;
  /** ISO time of its start. */
  at: string;
}

export const engineDir = () => join(appDir(), "speech", "local");
export const enginePath = () => join(engineDir(), "engine.json");
export const engineLockPath = () => join(engineDir(), "engine.lock");

/** What the file says; null when there is none or it makes no sense. */
export function readRecord(): EngineRecord | null {
  let text: string;
  try {
    text = readFileSync(enginePath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read ${enginePath()}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const r = JSON.parse(text) as Partial<EngineRecord> | null;
    const whole = (n: unknown, max: number) => Number.isInteger(n) && (n as number) > 0 && (n as number) <= max;
    if (!r || !whole(r.pid, 2 ** 32) || !whole(r.port, 65_535)) return null;
    return typeof r.token === "string" && typeof r.version === "string" && typeof r.at === "string" ? (r as EngineRecord) : null;
  } catch {
    return null; // broken JSON is replaced by the next engine
  }
}

export function writeRecord(record: EngineRecord): void {
  const tmp = `${enginePath()}.${process.pid}.tmp`;
  mkdirSync(engineDir(), { recursive: true, mode: 0o700 });
  rmSync(tmp, { force: true }); // an older one would keep its own mode
  writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
  renameSync(tmp, enginePath());
}

/** Removes the file; with `token` only when it is still that engine's. */
export function removeRecord(token?: string): void {
  if (token === undefined || readRecord()?.token === token) rmSync(enginePath(), { force: true });
}
