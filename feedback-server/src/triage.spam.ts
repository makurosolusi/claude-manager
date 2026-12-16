import type { Database } from "bun:sqlite";
import { SPAM_BURST_MAX, SPAM_BURST_MINUTES, SPAM_MAX_LINKS } from "./config.ts";

const MINUTE_MS = 60_000;
const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;

/** How many links (http(s):// or www.) the text holds. */
export const countLinks = (text: string): number => text.match(LINK_RE)?.length ?? 0;

export type SpamReason = "links" | "burst";

/**
 * Why a new report looks like spam, or null: more than SPAM_MAX_LINKS links, or more than SPAM_BURST_MAX reports from the
 * same address hash in the last SPAM_BURST_MINUTES (not counting the new item `selfId` itself). An empty address hash never bursts.
 */
export function spamReason(db: Database, text: string, ipHash: string, selfId: number, now = Date.now()): SpamReason | null {
  if (countLinks(text) > SPAM_MAX_LINKS) return "links";
  if (!ipHash) return null;
  const n = (db.query("SELECT COUNT(*) AS n FROM feedback WHERE ip_hash = ? AND created_at >= ? AND id <> ?").get(ipHash, now - SPAM_BURST_MINUTES * MINUTE_MS, selfId) as { n: number }).n;
  return n >= SPAM_BURST_MAX ? "burst" : null;
}
