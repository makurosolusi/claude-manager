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
  decision: "allow" | "ask" | "deny";
  result: LedgerResult;
  /** Short code, e.g. "exit-1" or "paused"; never program output. */
  reason?: string;
  /** File name of the page thumbnail taken after this action (a navigation), under history/<session>/thumbs/. */
  thumb?: string;
  /** How long the verb took, in ms. */
  ms?: number;
  /** How the page went after the verb, from agent-browser's observation: "full", "unchanged" or a delta. */
  change?: string;
  /** Failed requests and uncaught page errors the verb's observation listed (counts only, never the text). */
  net?: number;
  pageErr?: number;
  /** On a loop refusal: how many times the call had run. */
  loop?: number;
  /** The manager (caller session id) that drove the step; absent on rows written before it was recorded. */
  by?: string;
  /** host+path of the page after the step, when it was read. */
  to?: string;
  /** A short, masked argument of wait, click, press or find (browser.audit.ts stepArg); never typed text. */
  arg?: string;
  /** On a timeout: the limit agent-browser reported, in ms. */
  timeoutMs?: number;
}

/** The numbers and codes of one step that the row carries besides who, what and where. */
export type LedgerStep = Pick<LedgerRow, "ms" | "change" | "net" | "pageErr" | "loop" | "to" | "arg" | "timeoutMs">;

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
  return parseRows(text);
}

/** The valid rows in the text, in file order; a torn line is skipped. Row `n` elsewhere is the position in this list. */
export function parseRows(text: string): LedgerRow[] {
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
  // Rows of one millisecond keep their file order (append order), so the later one is the newer: sort by time, then by position, both descending.
  const pos = new Map(all.map((r, i) => [r, i] as const));
  all.sort((a, b) => b.ts - a.ts || pos.get(b)! - pos.get(a)!);
  const size = Math.min(Math.max(1, limit), LEDGER_PAGE_MAX);
  return { rows: all.slice(Math.max(0, offset), Math.max(0, offset) + size), total: all.length };
}
