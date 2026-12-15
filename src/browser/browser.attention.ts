import { CliError } from "../cli.error.ts";
import { isSessionId, readSession, updateSession, type StoredSession } from "./browser.registry.ts";

// "Needs you": an agent's browser hit a CAPTCHA, a login wall or anything a person must do. The session's `attention`
// holds the reason and `needsYouAt` when it was set; the host tells the owner once per value (dashboard notice and
// Telegram), the tile shows it, and a hand-back clears it.

/**
 * The usual human checks: `url` is matched against the page's host+path (known challenge hosts and paths only, so a page
 * merely about CAPTCHAs is not flagged), `title` against the page title.
 */
export const CHALLENGE_PATTERNS: readonly { on: "url" | "title"; re: RegExp; reason: string }[] = [
  { on: "url", re: /^(?:www\.)?(?:google\.com|recaptcha\.net)\/recaptcha\//i, reason: "a reCAPTCHA check" },
  { on: "url", re: /^(?:[a-z0-9-]+\.)*hcaptcha\.com\/(?:captcha|challenge)/i, reason: "an hCaptcha check" },
  { on: "url", re: /^challenges\.cloudflare\.com\/|\/cdn-cgi\/challenge-platform\//i, reason: "a Cloudflare check" },
  { on: "title", re: /^just a moment\b|^attention required!? \| cloudflare/i, reason: "a Cloudflare check" },
  { on: "title", re: /verify (?:that )?you(?:'re| are) (?:a )?human|are you a robot|^human verification\b/i, reason: "a human check" },
];
/** Telegram alerts per agent and rolling hour; past it, the dashboard notice still shows each one. */
export const TELEGRAM_ALERTS_PER_HOUR = 5;
/** Sessions the host remembers having told about; more than the session cap ever allows at once. */
export const TOLD_MAX = 64;
const HOUR_MS = 3_600_000;
/** Longest reason kept; the agent writes it. */
export const REASON_MAX = 200;
/** How often `browser wait` looks whether the owner has picked up a needs-you session. */
export const NEEDS_YOU_POLL_MS = 500;

/** What the owner is told about one needs-you state. */
export interface NeedsYouNote {
  session: string;
  agent: string;
  /** The Claude session that opened the browser: Telegram stays quiet while the owner watches that manager (unless AFK). */
  managerId: string | null;
  reason: string;
  at: number;
  /** Dashboard hash link to the Browser page with this session. */
  link: string;
}

/** The dashboard link to the Browser page with this session (the same form as `hashHref`, without loading React here). */
export const browserLink = (id: string): string => `#/browser?session=${encodeURIComponent(id)}`;

/** The reason text as stored: control characters out, trimmed, cut to REASON_MAX. */
export const cleanReason = (s: string): string => s.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, REASON_MAX);

/** The kind of human check a page looks like, or null. */
export function challengeOf(url: string, title: string): string | null {
  return CHALLENGE_PATTERNS.find((p) => p.re.test(p.on === "url" ? url : title.trim()))?.reason ?? null;
}

/**
 * Marks the session as needing the owner. `fresh` is true when it did not need them already (a new state, a new
 * `needsYouAt`); a second call while it still does only updates the reason. Null rec: no such session.
 */
export function markNeedsYou(id: string, reason: string, now: number): { rec: StoredSession | null; fresh: boolean } {
  let fresh = false;
  const rec = updateSession(id, (r) => {
    fresh = !r.attention || !r.needsYouAt;
    r.attention = cleanReason(reason) || "needs a person";
    if (fresh) r.needsYouAt = now;
    r.needsYouPage = r.url;
  });
  return { rec, fresh: !!rec && fresh };
}

/** Clears the needs-you state (the owner took over and handed back); true when there was one. */
export function clearNeedsYou(id: string): boolean {
  let had = false;
  updateSession(id, (r) => {
    had = !!r.attention;
    r.attention = null;
    r.needsYouAt = null;
  });
  return had;
}

/** The reason to flag this page with, or null: not a challenge, already flagged, or this page was flagged before. */
export function autoReason(rec: StoredSession, title: string): string | null {
  if (rec.attention || rec.needsYouPage === rec.url) return null;
  const kind = challengeOf(rec.url, title);
  return kind ? `The page looks like ${kind}` : null;
}

/** The note for the owner, or null when the session is gone or no longer needs them. */
export function noteOf(id: string): NeedsYouNote | null {
  const rec = readSession(id);
  if (!rec?.attention || !rec.needsYouAt) return null;
  return { session: id, agent: rec.owner.agent, managerId: rec.owner.callerId, reason: rec.attention, at: rec.needsYouAt, link: browserLink(id) };
}

export interface NeedsYouHostDeps {
  /** Telegram, under the same AFK, watching and quiet-hours rules as an approval. */
  notify: (note: NeedsYouNote) => void;
  /** One dismissable dashboard notice per code; `withdraw` drops it. */
  notice: (code: string, message: string) => void;
  withdraw: (code: string) => void;
  /** The reason as the dashboard may show it (privacy masking). */
  mask: (text: string) => string;
  now?: () => number;
}

const noticeCode = (session: string) => `browser-needs-you:${session}`;

/**
 * The host's `browser.needsYou` verb, called on every needs-you (a host that was down missed the earlier ones): one
 * notice and one Telegram alert per session and state, at most TELEGRAM_ALERTS_PER_HOUR alerts per agent. `sweep`
 * withdraws the notices of sessions that no longer need the owner; run it before the notices are read.
 */
export function needsYouHandler(d: NeedsYouHostDeps) {
  const now = d.now ?? Date.now;
  const told = new Map<string, number>();
  const sent = new Map<string, number[]>();
  function sweep(): void {
    for (const [session, at] of told) {
      if (noteOf(session)?.at === at) continue;
      told.delete(session);
      d.withdraw(noticeCode(session));
    }
  }
  /** True when this agent may get one more Telegram alert this hour; counts it. */
  function underCap(agent: string): boolean {
    const t = now();
    const recent = (sent.get(agent) ?? []).filter((at) => t - at < HOUR_MS);
    const ok = recent.length < TELEGRAM_ALERTS_PER_HOUR;
    if (ok) recent.push(t);
    if (recent.length) sent.set(agent, recent);
    else sent.delete(agent);
    return ok;
  }
  function verb({ session }: { session: string }): { notified: boolean } {
    if (typeof session !== "string" || !isSessionId(session)) throw new CliError("browser.needsYou: session must be a browser session id");
    sweep();
    const note = noteOf(session);
    if (!note || told.get(session) === note.at) return { notified: false };
    if (told.size >= TOLD_MAX) told.delete(told.keys().next().value!);
    told.set(session, note.at);
    const alert = underCap(note.agent);
    const held = alert ? "" : ` (Telegram alerts for ${note.agent} are paused: over ${TELEGRAM_ALERTS_PER_HOUR} this hour)`;
    d.withdraw(noticeCode(session));
    d.notice(noticeCode(session), `${note.agent}'s browser needs you: ${d.mask(note.reason)}. Take over on the Browser page: ${note.link}${held}`);
    if (alert) d.notify(note);
    return { notified: alert };
  }
  return { verb, sweep };
}

/** Result of waiting for the owner to pick up a needs-you session. */
export type PickUp = "owner" | "cleared" | "gone" | "timeout";

/** Blocks while the session needs the owner and the agent still holds it: until they take over, it clears, or `maxMs`. */
export async function waitForPickUp(id: string, maxMs: number, pollMs = NEEDS_YOU_POLL_MS): Promise<PickUp> {
  const start = Date.now();
  for (;;) {
    const rec = readSession(id);
    if (!rec) return "gone";
    if (rec.control === "owner") return "owner";
    if (!rec.attention) return "cleared";
    if (Date.now() - start >= maxMs) return "timeout";
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
