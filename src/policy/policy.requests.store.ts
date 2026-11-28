import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { PolicyRequest } from "./policy.types.ts";

// `policy-requests.json` (spec PLAN/10 §4.2, §8). The host daemon is its only writer; everyone else reads.

/** Answered requests kept in the file (the API lists pending + the last 50). */
export const REQUESTS_KEEP_ANSWERED = 50;
/** Answered requests older than this are dropped on every write. */
export const REQUESTS_PRUNE_DAYS = 30;
const DAY_MS = 86_400_000;
const [FILE_MODE, DIR_MODE] = [0o600, 0o700];

export const policyRequestsPath = () => join(appDir(), "policy-requests.json");

interface RequestsFile { version: 1; requests: PolicyRequest[] }

/** Every stored request, oldest first; empty when the file is missing. Throws (with the path) on unreadable or bad content. */
export function readRequests(): PolicyRequest[] {
  const path = policyRequestsPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read policy requests ${path}: ${(err as Error).message}`, { cause: err });
  }
  let data: Partial<RequestsFile>;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid JSON in ${path}: ${(err as Error).message}`, { cause: err });
  }
  if (data?.version !== 1 || !Array.isArray(data.requests)) throw new Error(`${path}: unsupported version or missing requests list`);
  return data.requests;
}

const answeredAt = (r: PolicyRequest) => Date.parse(r.answeredAt ?? r.createdAt);

/** Keeps every pending request plus the newest REQUESTS_KEEP_ANSWERED answered ones younger than REQUESTS_PRUNE_DAYS; order kept. */
export function pruneRequests(requests: PolicyRequest[], now: Date): PolicyRequest[] {
  const cutoff = now.getTime() - REQUESTS_PRUNE_DAYS * DAY_MS;
  const keep = new Set(
    requests.filter((r) => r.status !== "pending" && answeredAt(r) >= cutoff)
      .sort((a, b) => answeredAt(b) - answeredAt(a))
      .slice(0, REQUESTS_KEEP_ANSWERED),
  );
  return requests.filter((r) => r.status === "pending" || keep.has(r));
}

/** Prunes, then writes atomically (tmp file 0600, rename) in a 0700 dir; returns what was written. */
export function writeRequests(requests: PolicyRequest[], now = new Date()): PolicyRequest[] {
  const path = policyRequestsPath();
  const kept = pruneRequests(requests, now);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(appDir(), { recursive: true, mode: DIR_MODE });
    rmSync(tmp, { force: true }); // a leftover tmp would keep its old mode
    writeFileSync(tmp, `${JSON.stringify({ version: 1, requests: kept } satisfies RequestsFile, null, 2)}\n`, { mode: FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write policy requests ${path}: ${(err as Error).message}`, { cause: err });
  }
  return kept;
}
