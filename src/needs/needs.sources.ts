import { existsSync } from "node:fs";
import { loadConfigSync } from "../config/config.store.ts";
import { openDb } from "../db/db.schema.ts";
import { getRun } from "../jobs/job.ledger.ts";
import { listJobs, MAX_LIMIT } from "../jobs/job.store.ts";
import { jobSubject } from "../jobs/job.types.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { openPeersDb, peersDbPath } from "../peers/peers.db.ts";
import { reviewId } from "../peers/peers.review.command.ts";
import { listReview } from "../peers/peers.review.ts";
import { toolAsks } from "../toolbox/toolbox.asks.ts";
import { projectNamer } from "../tools/tools.project.ts";
import type { NeedsSources } from "./needs.build.ts";

// Sources of "Needs you" kept in files or a database of their own, read by needs.host.ts.

const epoch = (iso: string): number => Date.parse(iso) || 0;

/** Friends' requests for work that wait for his yes: the rule of the Inbox (`asksWork`), without the friends' words. */
export function friendsAsking(now: number): NeedsSources["friends"] {
  if (!existsSync(peersDbPath())) return [];
  const db = openPeersDb();
  try {
    const waiting = listReview(db).filter((r) => !!r.ask && r.expiresAt > now);
    const names = new Map(waiting.length ? listContacts(db).map((c) => [c.deviceId, c.name]) : []);
    return waiting.map((r) => ({ id: reviewId(r), name: names.get(r.fromDevice) ?? null, at: r.at }));
  } finally {
    db.close();
  }
}

/** Tools that wait for his yes, each with the name of the project it was made in. A name that cannot be read costs the line, not the card. */
export function toolsAsking(log: (line: string) => void): NeedsSources["tools"] {
  const asks = toolAsks(log);
  if (!asks.length) return asks;
  try {
    const db = openDb();
    try {
      const name = projectNamer(db, loadConfigSync());
      return asks.map((a) => ({ ...a, madeIn: name(a.project) }));
    } finally {
      db.close();
    }
  } catch (err) {
    log(`needs: naming the projects of the tools that wait for the owner failed: ${(err as Error).message}`);
    return asks;
  }
}

/** Jobs whose last run failed; `failStreak` spares reading the run of every other one. */
export async function failedJobs(): Promise<NeedsSources["jobs"]> {
  const failing = (await listJobs({ limit: MAX_LIMIT })).items.filter((j) => j.failStreak > 0 && j.lastRunId);
  return failing.flatMap((j) => {
    const r = getRun(j.lastRunId!);
    if (r?.status !== "failed" && r?.status !== "timeout") return [];
    const does = jobSubject(j, Infinity);
    return [{ id: j.id, runId: r.id, subject: j.type === "telegram" || j.type === "ask" || !j.brief.trim() ? does : `${does}: ${j.brief}`, timeout: r.status === "timeout", managerId: r.managerId || null, at: epoch(r.startedAt) }];
  });
}
