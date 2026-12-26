import type { Database } from "bun:sqlite";
import { FROM, KEY } from "../db/stats.repository.ts";
import type { CriticCounts, CriticTrack } from "../server/agents.types.ts";
import { readCriticRecord, type RecordLine } from "./critic.record.ts";
import { readLessons } from "./lessons.store.ts";
import { SHARED_KEY } from "./lessons.types.ts";

// What the critic's agent page shows: its record counted, the tokens it used and the lessons it holds.

const RECENT_MS = 30 * 24 * 3600_000;

const tokensSince = (db: Database, since: string): number =>
  db.query<{ n: number }, [string]>(`SELECT COALESCE(SUM(r.input + r.output + r.cache_read + r.cache_5m + r.cache_1h), 0) AS n ${FROM} WHERE r.ts >= ?1 AND ${KEY.role} = 'critic'`).get(since)!.n;

function count(lines: RecordLine[], tokens: number): CriticCounts {
  const c: CriticCounts = { looks: 0, sentBack: 0, passed: 0, points: 0, falseAlarms: 0, misses: 0, tokens };
  for (const l of lines) {
    if ("signal" in l) {
      if (l.signal === "miss") c.misses++;
      else c.falseAlarms++;
      continue;
    }
    c.looks++;
    if (l.verdict === "SEND BACK") c.sentBack++;
    else if (l.verdict) c.passed++;
    c.points += l.blocking + l.should + l.small;
  }
  return c;
}

export function criticTrack(db: Database, now = Date.now()): CriticTrack {
  const lines = readCriticRecord();
  const from = new Date(now - RECENT_MS).toISOString();
  const lessons = (readLessons(SHARED_KEY)?.items ?? [])
    .filter((l) => l.role === "critic" && !l.droppedAt)
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
    .map((l) => ({ id: l.id, text: l.text, source: l.from ?? (l.kind === "owner" ? "owner" as const : "learned" as const), at: l.lastAt }));
  return {
    ...count(lines, tokensSince(db, "")),
    recent: count(lines.filter((l) => l.at >= from), tokensSince(db, from)),
    since: lines[0]?.at ?? null,
    lessons,
  };
}
