import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { appDir } from "../app.paths.ts";
import { isPrivacy } from "./privacy.state.ts";

/** One running dashboard, as written to `<appDir>/run/dashboards/<pid>.json`. */
export interface DashboardEntry {
  pid: number;
  port: number;
  startedAt: string;
  version: string;
  /** Claude Code session that started it (`CLAUDE_CODE_SESSION_ID`, set in Bash tool subprocesses); null when the owner did. */
  agentSession: string | null;
  /** Privacy mode of that process, so the status line (another process) hides the project too. */
  privacy?: boolean;
}

export const dashboardsDir = () => join(appDir(), "run", "dashboards");
const entryPath = (pid: number) => join(dashboardsDir(), `${pid}.json`);

/** Records this process as a running dashboard (dir 0700, file 0600, written atomically). */
export function registerDashboard(port: number, now = new Date()): DashboardEntry {
  const entry: DashboardEntry = { pid: process.pid, port, startedAt: now.toISOString(), version: pkg.version, agentSession: process.env.CLAUDE_CODE_SESSION_ID || null, ...(isPrivacy() ? { privacy: true } : {}) };
  writeEntry(entry);
  return entry;
}

/** Records a privacy switch in this process's entry; nothing when it is not registered. */
export function recordPrivacy(privacy: boolean): void {
  const mine = listDashboards().find((e) => e.pid === process.pid);
  if (mine) writeEntry({ ...mine, privacy });
}

function writeEntry(entry: DashboardEntry): void {
  const path = entryPath(entry.pid);
  try {
    mkdirSync(dashboardsDir(), { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } catch (err) {
    throw new Error(`register dashboard ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Removes a dashboard's entry; missing is fine. */
export function unregisterDashboard(pid = process.pid): void {
  rmSync(entryPath(pid), { force: true });
}

const isEntry = (v: unknown): v is DashboardEntry => {
  const e = v as DashboardEntry;
  return !!e && Number.isInteger(e.pid) && Number.isInteger(e.port) && typeof e.startedAt === "string" && (e.agentSession === null || typeof e.agentSession === "string");
};

/** Every registered dashboard. A file that isn't a valid entry is junk in our own run dir and is removed. */
export function listDashboards(): DashboardEntry[] {
  let names: string[];
  try {
    names = readdirSync(dashboardsDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list ${dashboardsDir()}: ${(err as Error).message}`, { cause: err });
  }
  const out: DashboardEntry[] = [];
  for (const name of names.filter((n) => /^\d+\.json$/.test(n))) {
    const path = join(dashboardsDir(), name);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // removed by its dashboard meanwhile
      if (!(err instanceof SyntaxError)) throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
      // Malformed JSON: `parsed` stays null and the file is dropped below.
    }
    if (isEntry(parsed)) out.push(parsed);
    else rmSync(path, { force: true });
  }
  return out;
}
