import { existsSync } from "node:fs";
import { getRun } from "../jobs/job.ledger.ts";
import { listJobs, MAX_LIMIT } from "../jobs/job.store.ts";
import { jobSubject } from "../jobs/job.types.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { openPeersDb, peersDbPath } from "../peers/peers.db.ts";
import { reviewId } from "../peers/peers.review.command.ts";
import { listReview } from "../peers/peers.review.ts";
import type { NeedsSources } from "./needs.build.ts";

// Sources of "Needs you" kept in files or a database of their own; needs.host.ts reads them once per tick.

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
