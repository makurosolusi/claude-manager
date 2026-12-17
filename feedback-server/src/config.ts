import { join } from "node:path";
import { RELAY_LIMITS, type RelayLimits } from "./peers.config.ts";

export const MIN_TOKEN_LENGTH = 16;
export const MIN_PAGE_TOKEN_LENGTH = 24;
export const MAX_BODY_BYTES = 64 * 1024;

/** Submit limit per source address and hour (the address is the trusted proxy header, see intake.ts). */
export const SUBMIT_PER_IP_PER_HOUR = 30;
/** All accepted reports and repeats together per UTC day; protects the phone's disk against floods. */
export const DAILY_GLOBAL_CAP = 1000;
/** Retry-After seconds while submits are paused or the inbox is stopped. */
export const PAUSE_RETRY_AFTER_S = 3600;
export const STOP_RETRY_AFTER_S = 600;
/** Bearer tokens a reader scope may list, and comments one item may collect. */
export const MAX_SCOPE_PROJECTS = 100;
export const MAX_COMMENTS_PER_ITEM = 200;
/** Reader tokens are stamped as used at most this often, so reads do not write on every request. */
export const LAST_USED_GRANULARITY_MS = 60_000;

/** Trashed items are purged for good after this many days (hourly sweep, and once at start). */
export const TRASH_KEEP_DAYS = 30;
export const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** Admin item API: ids per bulk call, items per import, import body size, samples in a clean preview, page sizes, export batch. */
export const BULK_MAX = 500;
export const IMPORT_MAX = 1000;
export const IMPORT_MAX_BYTES = 8 * 1024 * 1024;
export const CLEAN_SAMPLES = 20;
export const ADMIN_PAGE_DEFAULT = 50;
export const ADMIN_PAGE_MAX = 200;
export const EXPORT_BATCH = 200;

/** Near-duplicates: Jaccard on word sets at or above this joins a group; at most this many open items of the project are compared; each text is cut to this many words. */
export const SIMILAR_THRESHOLD = 0.6;
export const SIMILAR_CANDIDATES = 500;
export const SIMILAR_WORD_CAP = 80;
/** Spam: more distinct hosts linked than this, or SPAM_BURST_MAX near-identical (Jaccard at least SPAM_BURST_SIMILARITY) reports from one address within SPAM_BURST_MINUTES, sets status spam. At most SPAM_BURST_SCAN recent reports of that address are compared. */
export const SPAM_MAX_LINKS = 3;
export const SPAM_BURST_MAX = 8;
export const SPAM_BURST_MINUTES = 10;
export const SPAM_BURST_SIMILARITY = 0.9;
export const SPAM_BURST_SCAN = 100;
/** Triage admin API: rules the server keeps, rules and audit entries per page. */
export const RULES_MAX = 200;
/** Clean-up suggestions: spam and done items older than these many days, and untouched new items. */
export const SUGGEST_SPAM_DAYS = 14;
export const SUGGEST_DONE_DAYS = 90;
export const SUGGEST_NEW_DAYS = 180;
/** Stats windows in days. */
export const STATS_WINDOWS = [7, 30] as const;
export const STATS_PROJECTS_MAX = 50;

export interface Limits {
  perIpPerHour: number;
  dailyCap: number;
}

export interface Config {
  limits: Limits;
  relay: RelayLimits;
  port: number;
  host: string;
  dataDir: string;
  adminToken: string;
  /** token -> device name */
  devices: Map<string, string>;
  pageToken: string | null;
  /** Name of the one header the deploy's proxy sets with the real client address (e.g. cf-connecting-ip); null = use the socket / rightmost x-forwarded-for. Relay only. */
  trustedIpHeader: string | null;
}

/** Throws a message naming the bad variable (never its value) so a misconfigured site fails loudly at start. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const adminToken = env.FEEDBACK_ADMIN_TOKEN?.trim() ?? "";
  if (adminToken.length < MIN_TOKEN_LENGTH) throw new Error(`FEEDBACK_ADMIN_TOKEN must be set (>= ${MIN_TOKEN_LENGTH} chars)`);

  const devices = new Map<string, string>();
  for (const pair of (env.FEEDBACK_DEVICE_TOKENS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const i = pair.indexOf(":");
    const name = pair.slice(0, i);
    const token = pair.slice(i + 1);
    if (i < 1 || !/^[A-Za-z0-9._-]{1,40}$/.test(name)) throw new Error("FEEDBACK_DEVICE_TOKENS: each entry must be name:token (name A-Z a-z 0-9 . _ -)");
    if (token.length < MIN_TOKEN_LENGTH) throw new Error(`FEEDBACK_DEVICE_TOKENS: token of device "${name}" is shorter than ${MIN_TOKEN_LENGTH} chars`);
    if (token === adminToken || devices.has(token)) throw new Error(`FEEDBACK_DEVICE_TOKENS: token of device "${name}" is not unique`);
    devices.set(token, name);
  }

  const rawPort = env.PORT ?? "3001";
  const port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : 0;
  if (port < 1 || port > 65535) throw new Error("PORT must be an integer 1-65535");
  const pageToken = env.FEEDBACK_PAGE_TOKEN?.trim() || null;
  if (pageToken && pageToken.length < MIN_PAGE_TOKEN_LENGTH) throw new Error(`FEEDBACK_PAGE_TOKEN must be at least ${MIN_PAGE_TOKEN_LENGTH} chars when set`);
  const trustedIpHeader = env.FEEDBACK_TRUSTED_IP_HEADER?.trim().toLowerCase() || null;
  if (trustedIpHeader && !/^[a-z0-9-]{1,40}$/.test(trustedIpHeader)) throw new Error("FEEDBACK_TRUSTED_IP_HEADER must be a header name (a-z 0-9 -)");
  return {
    limits: { perIpPerHour: SUBMIT_PER_IP_PER_HOUR, dailyCap: DAILY_GLOBAL_CAP },
    relay: { ...RELAY_LIMITS },
    port,
    host: "127.0.0.1",
    dataDir: env.FEEDBACK_DATA_DIR ?? join(process.cwd(), "data"),
    adminToken,
    devices,
    pageToken,
    trustedIpHeader,
  };
}
