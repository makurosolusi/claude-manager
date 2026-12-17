import { appendFileSync, mkdirSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { historyDir, historySessionDir, isHistoryName } from "./browser.paths.ts";

// The browser ledger: one JSON line per agent action, kept per session under browser/history/<session>/ledger.jsonl so
// a closed session stays readable and retention can drop whole sessions. Typed text, URL queries and tool output are
// never recorded: a row holds the verb word, the page as host+path and a short code for the result.

export type LedgerResult = "ok" | "error" | "denied";
export interface LedgerRow {
  /** Epoch ms. */
  ts: number;
  session: string;
  agent: string;
  profile: string;
  /** host+path of the page, no query. */
  target: string;
  verb: string;
  decision: "allow" | "deny";
  result: LedgerResult;
  /** Short code, e.g. "exit-1" or "paused"; never program output. */
  reason?: string;
  /** File name of the page thumbnail taken after this action (a navigation), under history/<session>/thumbs/. */
  thumb?: string;
}

export interface LedgerFilter {
  agent?: string;
  profile?: string;
  session?: string;
  /** Epoch ms, inclusive. */
  from?: number;
  to?: number;
}
export const LEDGER_PAGE_DEFAULT = 50;
export const LEDGER_PAGE_MAX = 200;
export const LEDGER_FILE = "ledger.jsonl";
const FILE = LEDGER_FILE;
const PRIVATE_DIR = 0o700;

/** Appends one row; returns an error text instead of throwing (the ledger never changes an action). */
export function appendLedger(row: LedgerRow): string | null {
  try {
    const dir = historySessionDir(row.session);
    mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
    appendFileSync(join(dir, FILE), `${JSON.stringify(row)}\n`, { mode: 0o600 });
    return null;
  } catch (err) {
    return `ledger append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
}

const matches = (r: LedgerRow, f: LedgerFilter) =>
  (!f.agent || r.agent === f.agent) && (!f.profile || r.profile === f.profile) && (!f.session || r.session === f.session) &&
  (f.from === undefined || r.ts >= f.from) && (f.to === undefined || r.ts <= f.to);

/** The rows of one session folder; a missing folder or file is none, a torn line is skipped. */
export async function readSessionRows(dirName: string): Promise<LedgerRow[]> {
  let text: string;
  try {
    text = await readFile(join(historySessionDir(dirName), FILE), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read browser ledger ${dirName}: ${(err as Error).message}`, { cause: err });
  }
  const rows: LedgerRow[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as LedgerRow;
      if (typeof r.ts === "number" && typeof r.verb === "string") rows.push(r);
    } catch {
      continue; // a torn last line from a crash; the rest still reads
    }
  }
  return rows;
}

/** Folder names under history/ (sessions and the no-session folder); [] when there is no history yet. */
export async function historyFolders(): Promise<string[]> {
  try {
    return (await readdir(historyDir(), { withFileTypes: true })).filter((e) => e.isDirectory() && isHistoryName(e.name)).map((e) => e.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list browser history: ${(err as Error).message}`, { cause: err });
  }
}

/** Rows matching the filter, newest first; `total` counts every match, `rows` is one page. */
export async function readLedger(f: LedgerFilter, limit = LEDGER_PAGE_DEFAULT, offset = 0): Promise<{ rows: LedgerRow[]; total: number }> {
  const folders = f.session ? [f.session] : await historyFolders();
  const all = (await Promise.all(folders.map(readSessionRows))).flat().filter((r) => matches(r, f));
  all.sort((a, b) => b.ts - a.ts);
  const size = Math.min(Math.max(1, limit), LEDGER_PAGE_MAX);
  return { rows: all.slice(Math.max(0, offset), Math.max(0, offset) + size), total: all.length };
}
