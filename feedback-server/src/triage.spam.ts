import type { Database } from "bun:sqlite";
import { SPAM_BURST_MAX, SPAM_BURST_MINUTES, SPAM_BURST_SCAN, SPAM_BURST_SIMILARITY, SPAM_MAX_LINKS } from "./config.ts";
import { hasStackTrace } from "./triage.classify.ts";
import { jaccard, wordSet } from "./triage.similar.ts";

const MINUTE_MS = 60_000;
/** A link and its host: `http(s)://host` (host may be a bracketed IPv6 address) or `www.host`. */
const LINK_RE = /\b(?:https?:\/\/|www\.)(\[[^\]\s]+\]|[^\s/:?#<>"')]+)[^\s<>"')]*/gi;
/** Hosts that point at the reporter's own machine: a stack trace or a dev server URL, never an advertisement. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** How many distinct non-local hosts the text links to (the same host twice counts once). */
export function countLinks(text: string): number {
  const hosts = new Set<string>();
  for (const m of text.matchAll(LINK_RE)) {
    const host = m[1]!.toLowerCase();
    if (!LOCAL_HOSTS.has(host)) hosts.add(host);
  }
  return hosts.size;
}

export type SpamReason = "links" | "burst";

/**
 * Why a new report looks like spam, or null. "links": more than SPAM_MAX_LINKS distinct non-local hosts (never for a text with a
 * stack trace). "burst": at least SPAM_BURST_MAX earlier reports from the same address hash in the last SPAM_BURST_MINUTES that
 * are near-identical (Jaccard of at least SPAM_BURST_SIMILARITY) to this one, so a queue flush of different reports, or an office
 * sharing one address, is not spam. `selfId` is the new item itself. An empty address hash never bursts.
 */
export function spamReason(db: Database, text: string, ipHash: string, selfId: number, now = Date.now()): SpamReason | null {
  if (!hasStackTrace(text) && countLinks(text) > SPAM_MAX_LINKS) return "links";
  if (!ipHash) return null;
  const recent = db.query("SELECT title, substr(body, 1, 1000) AS body FROM feedback WHERE ip_hash = ? AND created_at >= ? AND id <> ? ORDER BY id DESC LIMIT ?")
    .all(ipHash, now - SPAM_BURST_MINUTES * MINUTE_MS, selfId, SPAM_BURST_SCAN) as { title: string; body: string }[];
  const mine = wordSet(text);
  const same = recent.reduce((n, r) => n + (jaccard(mine, wordSet(`${r.title} ${r.body}`)) >= SPAM_BURST_SIMILARITY ? 1 : 0), 0);
  return same >= SPAM_BURST_MAX ? "burst" : null;
}
