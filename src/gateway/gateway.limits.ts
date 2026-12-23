import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeSecretFile } from "../claude/connection.file.ts";
import { hostDir } from "../host/host.paths.ts";

// What each connection really accepts, learned from its own answers (docs/plans/smart-connections-gaps.md, Gap 1).
// Kept in `<hostDir>/connection.limits.json`, keyed on entry id, token fingerprint and provider model, so a new token or
// model is a new key. `est` is the gateway's own character estimate (`countTokens`); `ratio` is the provider's real
// prompt tokens per estimated token, so every figure here compares like with like.

export interface LimitRecord {
  /** Largest real prompt (tokens) the provider accepted. */
  okTokens: number | null;
  /** Smallest real prompt (tokens) it rejected as too large. */
  failTokens: number | null;
  /** Moving average of real/estimated prompt tokens. */
  ratio: number | null;
  /** Epoch ms of the last change. */
  at: number;
}
export interface LimitsState { version: 1; limits: Record<string, LimitRecord> }

/** Weight of the newest sample in the ratio average. */
const EMA = 0.3;
/** Claude Code compacts at about 92% of its window; 85% of the fail point keeps compaction clear of it. */
const WINDOW_SHARE = 0.85;
/** A window is never set below this: a too-low value would compact constantly. */
export const MIN_WINDOW = 100_000;
/** A failure older than this no longer sets the window (the provider may have raised its limit). */
export const WINDOW_TTL_MS = 7 * 24 * 3_600_000;
/** A failure older than this no longer refuses a request early. */
export const REFUSE_TTL_MS = 24 * 3_600_000;

export const limitKey = (entryId: string, fp: string | null, model: string): string => `${entryId}|${fp ?? ""}|${model}`;

export const limitsPath = (): string => join(hostDir(), "connection.limits.json");

/** The stored state; a missing, unreadable or malformed file reads as empty. */
export function readLimits(path: string = limitsPath()): LimitsState {
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as { limits?: unknown } | null;
    const l = j && typeof j === "object" && !Array.isArray(j) ? j.limits : undefined;
    return { version: 1, limits: l && typeof l === "object" && !Array.isArray(l) ? (l as Record<string, LimitRecord>) : {} };
  } catch {
    return { version: 1, limits: {} }; // missing or corrupt: start over, the worst case is a limit learned again
  }
}

export function writeLimits(s: LimitsState, path: string = limitsPath()): void {
  writeSecretFile(path, JSON.stringify(s));
}

const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const fresh = (now: number): LimitRecord => ({ okTokens: null, failTokens: null, ratio: null, at: now });

/** A success: `promptTokens` is the provider's real count. True when the state changed. */
export function learnOk(s: LimitsState, key: string, est: number, promptTokens: number, now: number): boolean {
  if (!num(promptTokens) || !num(est)) return false;
  const r = s.limits[key] ?? fresh(now);
  const sample = promptTokens / est;
  r.ratio = r.ratio === null ? sample : r.ratio * (1 - EMA) + sample * EMA;
  r.okTokens = Math.max(r.okTokens ?? 0, promptTokens);
  if (r.failTokens !== null && promptTokens >= r.failTokens) r.failTokens = null;
  r.at = now;
  s.limits[key] = r;
  return true;
}

/** A "too large" answer for a request estimated at `est`. True when the state changed. */
export function learnFail(s: LimitsState, key: string, est: number, now: number): boolean {
  if (!num(est)) return false;
  const r = s.limits[key] ?? fresh(now);
  const tokens = Math.floor(est * (r.ratio ?? 1));
  r.failTokens = r.failTokens === null ? tokens : Math.min(r.failTokens, tokens);
  r.at = now;
  s.limits[key] = r;
  return true;
}

/** The auto-compact window for an entry: from its smallest recent fail point over all models, or null when none is known. */
export function compactWindow(s: LimitsState, entryId: string, fp: string | null, now: number): number | null {
  const size = learnedSize(s, entryId, fp, now);
  return size === null ? null : Math.max(MIN_WINDOW, size);
}

/** The size an entry can hold when it is under MIN_WINDOW, the least an auto-compact window can say; else null. */
export function smallContext(s: LimitsState, entryId: string, fp: string | null, now: number): number | null {
  const size = learnedSize(s, entryId, fp, now);
  return size !== null && size < MIN_WINDOW ? size : null;
}

function learnedSize(s: LimitsState, entryId: string, fp: string | null, now: number): number | null {
  const prefix = `${entryId}|${fp ?? ""}|`;
  let min: number | null = null;
  for (const [k, r] of Object.entries(s.limits)) {
    if (!k.startsWith(prefix) || !num(r?.failTokens) || now - r.at >= WINDOW_TTL_MS) continue;
    min = min === null ? r.failTokens : Math.min(min, r.failTokens);
  }
  return min === null ? null : Math.floor(min * WINDOW_SHARE);
}

/** True when a request estimated at `est` would be refused anyway: it is at or over a fail point seen within 24 h. */
export function tooBig(r: LimitRecord | undefined, est: number, now: number): boolean {
  if (!r || !num(r.failTokens) || now - r.at >= REFUSE_TTL_MS) return false;
  return est * (r.ratio ?? 1) >= r.failTokens;
}
