import { appendFile, chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { SPEECH_PROVIDERS } from "./speech.catalog.ts";
import type { SpeechProviderId, SpeechRole, SpeechUsage, UsageRow } from "./speech.types.ts";

// The speech usage ledger: one JSON line per provider call, appended, mode 0600. Over USAGE_PRUNE_BYTES it keeps the last
// USAGE_KEEP_DAYS days. Rows carry provider, role, outcome, seconds or characters and cost; never text or a key.

export const USAGE_PRUNE_BYTES = 2 * 1024 * 1024;
export const USAGE_KEEP_DAYS = 90;
const FILE_MODE = 0o600;
const DAY_MS = 86_400_000;

/** Why a dictation was written down from its clip and not taken from the live words: the line was not ready at Stop, speech came before
 *  the microphone's audio was read, the browser held that audio, there was no live line (or it had no text), or its text took too long. */
export const LIVE_MISSES = ["not-ready", "missed-start", "held", "none", "timeout"] as const;
export type LiveMiss = (typeof LIVE_MISSES)[number];
/** A clip's row: `why` the live words were not used, and how long after Stop the clip was sent. */
export type ClipRow = UsageRow & { why?: LiveMiss; afterMs?: number };
/** The two from the page's headers; anything else is left out, so nothing but these words and a number reaches the ledger. */
export function clipFacts(why: string | null, afterMs: string | null): Pick<ClipRow, "why" | "afterMs"> {
  const known = LIVE_MISSES.find((w) => w === why);
  if (!known) return {};
  return afterMs && /^\d{1,7}$/.test(afterMs) ? { why: known, afterMs: Number(afterMs) } : { why: known };
}

export const usagePath = (): string => join(appDir(), "speech", "usage.jsonl");
const lockOf = (path: string) => `${path}.lock`;

const isRow = (v: unknown): v is UsageRow => !!v && typeof v === "object" && typeof (v as UsageRow).at === "string" && typeof (v as UsageRow).id === "string" && typeof (v as UsageRow).ok === "boolean";

function parse(text: string): UsageRow[] {
  const rows: UsageRow[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (isRow(v)) rows.push(v);
    } catch {
      // a half-written line (a crash mid-append) is skipped; the next rows still count
    }
  }
  return rows;
}

async function readAll(path: string): Promise<UsageRow[]> {
  try {
    return parse(await readFile(path, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read speech usage ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Keeps rows newer than `keepDays` before `now`; returns how many were dropped. Holds the ledger lock. */
export async function pruneUsage(now: number, path = usagePath(), keepDays = USAGE_KEEP_DAYS): Promise<number> {
  assertTestWriteSafe(path);
  return withFileLock(lockOf(path), () => pruneLocked(now, path, keepDays));
}

async function pruneLocked(now: number, path: string, keepDays: number): Promise<number> {
  const rows = await readAll(path);
  const cut = now - keepDays * DAY_MS;
  const kept = rows.filter((r) => Date.parse(r.at) >= cut);
  if (kept.length === rows.length) return 0;
  const tmp = `${path}.tmp`;
  await writeFile(tmp, kept.map((r) => `${JSON.stringify(r)}\n`).join(""), { mode: FILE_MODE });
  await rename(tmp, path);
  return rows.length - kept.length;
}

/** Appends one row (creating the folder and the 0600 file), then prunes when the file grew past USAGE_PRUNE_BYTES. */
export async function appendUsage(row: UsageRow, path = usagePath(), now = Date.now()): Promise<void> {
  assertTestWriteSafe(path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await withFileLock(lockOf(path), async () => {
    await appendFile(path, `${JSON.stringify(row)}\n`, { mode: FILE_MODE });
    await chmod(path, FILE_MODE);
    if ((await stat(path)).size > USAGE_PRUNE_BYTES) await pruneLocked(now, path, USAGE_KEEP_DAYS);
  });
}

/** Rows at or after `sinceMs`, oldest first. */
export async function readUsage(sinceMs: number, path = usagePath()): Promise<UsageRow[]> {
  return (await readAll(path)).filter((r) => Date.parse(r.at) >= sinceMs);
}

/** Rows of the calendar month (local time) that holds `now`. */
export const monthRows = (rows: readonly UsageRow[], now: number): UsageRow[] => {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return rows.filter((r) => Date.parse(r.at) >= start);
};

/** The newest row of a provider in a role, if any (the Settings status comes from it). */
export const lastRow = (rows: readonly UsageRow[], id: SpeechProviderId, role: SpeechRole): UsageRow | undefined => rows.findLast((r) => r.id === id && r.role === role);

/** Totals per provider; providers without rows are left out. */
export function summariseUsage(rows: readonly UsageRow[]): SpeechUsage {
  const providers: SpeechUsage["providers"] = [];
  for (const id of Object.keys(SPEECH_PROVIDERS) as SpeechProviderId[]) { // also the services that are gone: what they cost stays in the past months
    const mine = rows.filter((r) => r.id === id);
    if (!mine.length) continue;
    const ok = mine.filter((r) => r.ok);
    const listen = ok.filter((r) => r.role === "listen");
    const speak = ok.filter((r) => r.role === "speak");
    providers.push({
      id, name: SPEECH_PROVIDERS[id].name,
      listen: { n: listen.length, seconds: listen.reduce((s, r) => s + (r.seconds ?? 0), 0) },
      speak: { n: speak.length, chars: speak.reduce((s, r) => s + (r.chars ?? 0), 0) },
      usd: ok.reduce((s, r) => s + (r.usd ?? 0), 0),
      unpriced: ok.filter((r) => r.usd === null).length,
      fallbacks: ok.filter((r) => r.fallback).length,
    });
  }
  return { providers, totalUsd: rows.reduce((s, r) => s + (r.ok ? (r.usd ?? 0) : 0), 0) }; // every row, also those of a retired provider
}
