// The judgement of the Browser page: what was read goes in, the header line, suggestions, profile rows, places and recent cards come out (docs/plans/smart-browser-page.md).
import type { HistoryOutcome, HistorySession, RecentPage } from "../../browser/browser.history.ts";
import { idleDays, keepReason, LEFTOVER_DAYS } from "../../browser/browser.profiles.keep.ts";
import type { ProfileView } from "../../server/browser.profiles.api.ts";
import { addressOf, GOOGLE_SEARCH } from "./browser.address.ts";
import { failureText, outcomeLabel, placeLabel } from "./browser.labels.ts";
import { recentForm } from "./browser.recent.ts";
import { BROWSER_SMART_SAY } from "./browser.smart.words.ts";
import { stageMode, waitsFor, withoutVideo, type BrowserSession } from "./browser.view.ts";
import { driverOf, liveCallName, type ManagerFields } from "./browser.who.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtRelative } from "./format.ts";
import { fmtBytes } from "./machine.ts";

export type { ProfileView, RecentPage };

/** A read of the server: null while loading, "failed" when it did not answer. */
export type Read<T> = T | null | "failed";
export interface BrowserFacts {
  sessions: Read<BrowserSession[]>;
  profiles: Read<ProfileView[]>;
  recent: Read<RecentPage[]>;
  /** The history of the last 24 h. */
  history: Read<HistorySession[]>;
  managers: readonly ManagerFields[];
  /** Most browsers at once on this machine; null when not read. */
  cap: number | null;
  /** Watch-only browsers shown beside ours (started outside claude-manager). */
  seen?: number;
  /** The owner's video panel browser: not listed, but it takes a place under the cap. */
  video?: number;
  /** Set when refreshes fail and the list is too old to judge (machine.ts `staleLine`). */
  stale?: string | null;
}
export interface BrowserVerdict { level: "good" | "warn" | "unknown"; title: string; line: string; takeOver?: string }
export type BrowserAdvice = { tone: ToneKey; name: string; why: string; action: string } & (
  | { kind: "leftovers"; id: "leftovers"; names: string[]; bytes: number; bytesKnown: boolean }
  | { kind: "failed"; id: `failed:${string}`; session: string }
);
export interface StartPlace { url: string; label: string }
export interface ProfileChoice { name: string; line: string; inUse: boolean }
export interface RecentCard { session: string; profile: string; thumb: string; name: string; who: string; when: string; outcome: HistoryOutcome; outcomeText: string; url: string | null; history: string }

const DAY_MS = 24 * 3_600_000;
/** The agent name the server records for the owner's own browser (browser.owner.ts). */
const OWNER_AGENT = "owner";
const MAX_PLACES = 5;
const LOCAL_HOST_RE = /^(localhost|0\.0\.0\.0|\[::1\]|127(\.\d+){3})$/;

/** A place as the recent rows and chips name it: without the "www." every site may carry. */
const siteName = (target: string): string => placeLabel(target).replace(/^www\./, "");
const listOf = <T>(read: Read<T[]>): T[] => (Array.isArray(read) ? read : []);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Epoch ms of an ISO date; null when missing or broken. */
function timeOf(iso: string | null): number | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : t;
}
const agoOf = (at: number | null, now: number): string | null => (at !== null && Number.isFinite(new Date(at).getTime()) ? fmtRelative(new Date(at).toISOString(), now) : null);

/** Who drove a recorded session: the manager, "you" for the owner's own browser, else the agent's nickname. */
function whoDrove(by: string | null | undefined, agent: string, managers: readonly ManagerFields[]): string {
  const d = driverOf(by, managers, agent);
  return !d.id && agent === OWNER_AGENT ? BROWSER_SMART_SAY().you : d.call;
}

export function browserVerdict(f: BrowserFacts, now: number): BrowserVerdict {
  const t = BROWSER_SMART_SAY();
  if (f.sessions === null) return { level: "unknown", title: t.loading, line: "" };
  if (f.sessions === "failed") return { level: "unknown", title: t.unread, line: t.unreadLine };
  if (f.stale) return { level: "unknown", title: f.stale, line: "" };
  const open = withoutVideo(f.sessions);
  const seen = f.seen ?? 0;
  // Counted as the server does (browser.session.ts): watch-only browsers and the video panel take places too.
  const used = open.length + seen + (f.video ?? 0);
  const room = f.cap === null ? null : f.cap > used ? (used ? t.roomMore : t.room)(f.cap - used) : t.noRoom;
  const lineOf = (first: string | null) => capital([first, room].filter(Boolean).join(" · "));
  const who = (s: BrowserSession) => liveCallName(s, f.managers) ?? t.you;

  const waiting = open.find((s) => waitsFor(s));
  if (waiting) {
    const wait = waitsFor(waiting)!;
    // A site's question and a held click are answered on the stage, not by taking the browser over.
    return { level: "warn", title: capital(t.needs(who(waiting))), line: lineOf(wait.text), takeOver: wait.kind === "attention" ? waiting.id : undefined };
  }
  if (open.length) {
    const agents = [...new Set(open.filter((s) => s.control !== "owner").flatMap((s) => liveCallName(s, f.managers) ?? []))];
    const ours = agents.length ? t.working(agents) : t.yours(open.length);
    return { level: "good", title: t.open(open.length + seen), line: lineOf([ours, seen ? t.watched(seen) : null].filter(Boolean).join(" · ")) };
  }
  if (seen) return { level: "good", title: t.openWatched(seen), line: lineOf(null) };
  if (f.recent === "failed") return { level: "good", title: t.none, line: lineOf(t.historyUnread) };
  const last = [...listOf(f.recent)].sort((a, b) => b.at - a.at)[0];
  const ago = last ? agoOf(last.at, now) : null;
  return { level: "good", title: t.none, line: lineOf(last && ago ? t.usedOne(capital(whoDrove(last.by, last.agent, f.managers)), ago) : null) };
}

/** A profile nobody would miss; the rule is the server's too (browser.profiles.keep.ts). */
export const isLeftover = (p: ProfileView, now: number): boolean => keepReason(p, now) === null;

/** The owner's own browser that has been idle longest, offered for closing only when the cap is full. */
export function idleOwn(sessions: readonly BrowserSession[], cap: number | null, unlisted = 0): BrowserSession | undefined {
  if (cap === null || sessions.length + unlisted < cap) return undefined;
  return sessions.filter((s) => stageMode(s) === "own").sort((a, b) => a.lastBeat - b.lastBeat)[0];
}

/** Leftover profiles smaller than this together are not worth advice. */
export const LEFTOVER_MIN_BYTES = 10 * 1024 * 1024;

/** `bytes` adds up the measured sizes; `bytesKnown` is false while any of them is not measured. */
export function leftovers(profiles: readonly ProfileView[], now: number): { profiles: ProfileView[]; bytes: number; bytesKnown: boolean } {
  const found = profiles.filter((p) => isLeftover(p, now));
  return { profiles: found, bytes: found.reduce((n, p) => n + (p.bytes ?? 0), 0), bytesKnown: found.every((p) => p.bytes !== null) };
}

function leftoverAdvice(profiles: readonly ProfileView[], sessions: readonly BrowserSession[], now: number): BrowserAdvice[] {
  const found = leftovers(profiles.filter((p) => !sessions.some((s) => s.profile === p.name)), now);
  if (found.bytes < LEFTOVER_MIN_BYTES) return [];
  const t = BROWSER_SMART_SAY();
  const name = t.leftoverName(found.profiles.length);
  return [{
    kind: "leftovers", id: "leftovers", tone: "info", why: t.leftoverWhy(LEFTOVER_DAYS), action: t.toTrash,
    name: found.bytesKnown ? `${name} · ${fmtBytes(found.bytes)}` : name,
    names: found.profiles.map((p) => p.name), bytes: found.bytes, bytesKnown: found.bytesKnown,
  }];
}

/** The newest failed session of the last 24 h whose driver had no good one afterwards. */
function failedAdvice(history: readonly HistorySession[], managers: readonly ManagerFields[], now: number): BrowserAdvice[] {
  const driver = (s: HistorySession) => s.by ?? s.agent;
  const day = history.filter((s) => now - s.lastTs <= DAY_MS).sort((a, b) => b.lastTs - a.lastTs);
  const bad = day.find((s, i) => s.outcome === "failed" && !day.slice(0, i).some((later) => later.outcome === "done" && driver(later) === driver(s)));
  if (!bad) return [];
  const t = BROWSER_SMART_SAY();
  const who = whoDrove(bad.by, bad.agent, managers);
  const why = bad.failure ? failureText({ ...bad.failure, result: bad.failure.reason === "paused" || bad.failure.reason === "loop" ? "denied" : "error" }) : "";
  const place = placeLabel(bad.failure?.target || bad.lastTarget);
  return [{
    kind: "failed", id: `failed:${bad.id}`, session: bad.id, tone: "warning", action: t.seeWhat,
    name: who === t.you ? t.yourFailedName : t.failedName(capital(who)),
    why: why && place ? t.failedOn(why, place) : why || place,
  }];
}

/** What is worth doing. No "log in" row: the history does not record that a page waited for the owner. */
export function browserAdvice(f: BrowserFacts, dismissed: ReadonlySet<string>, now: number): BrowserAdvice[] {
  // Without the live list a profile in use could be offered for the Trash.
  const tidy = Array.isArray(f.sessions) ? leftoverAdvice(listOf(f.profiles), f.sessions, now) : [];
  return [...tidy, ...failedAdvice(listOf(f.history), f.managers, now)].filter((a) => !dismissed.has(a.id));
}

/** The live session holding the profile itself, else one working on a copy of it. */
const liveOn = (name: string, sessions: readonly BrowserSession[]) => sessions.find((s) => s.profile === name && !s.clone) ?? sessions.find((s) => s.profile === name);

/** "In use by parrot", or null when the profile is free. A holder that is neither live nor a manager stays unnamed. */
function inUseText(p: ProfileView, managers: readonly ManagerFields[], sessions: readonly BrowserSession[]): string | null {
  const t = BROWSER_SMART_SAY();
  const live = liveOn(p.name, sessions);
  if (live) return t.inUse(liveCallName(live, managers) ?? t.you);
  if (!p.heldBy) return null;
  const holder = managers.find((m) => m.id === p.heldBy);
  return t.inUse(holder ? driverOf(holder.id, managers, holder.agent ?? "").call : null);
}

export function profileLine(p: ProfileView, managers: readonly ManagerFields[], sessions: readonly BrowserSession[], now: number): string {
  const t = BROWSER_SMART_SAY();
  const usedAgo = agoOf(timeOf(p.lastUsedAt), now);
  // One from before the tracking is never suggested: its row says its age so the owner can judge it.
  const idle = p.ownerTracked ? null : idleDays(p, now);
  const used = idle !== null && idle > LEFTOVER_DAYS ? t.idle(Math.floor(idle))
    : usedAgo ? t.used(usedAgo, p.lastBy ? whoDrove(p.lastBy.by, p.lastBy.agent, managers) : null) : p.lastUsedAt ? null : t.notUsed;
  const loginAgo = agoOf(timeOf(p.lastLoginAt), now);
  return [
    inUseText(p, managers, sessions) ?? (p.own ? t.videoPanel : used),
    loginAgo ? t.loggedIn(loginAgo) : null,
    p.sessions > 0 ? t.sessions(p.sessions) : null,
    p.bytes === null ? null : fmtBytes(p.bytes),
  ].filter(Boolean).join(" · ");
}

const byLastUse = (a: ProfileView, b: ProfileView) => (timeOf(b.lastUsedAt) ?? 0) - (timeOf(a.lastUsedAt) ?? 0) || a.name.localeCompare(b.name);

export function orderProfiles(profiles: readonly ProfileView[], sessions: readonly BrowserSession[], now: number): { main: ProfileView[]; leftovers: ProfileView[] } {
  const inUse = (p: ProfileView) => Boolean(p.heldBy) || Boolean(liveOn(p.name, sessions));
  const old = (p: ProfileView) => !inUse(p) && isLeftover(p, now);
  return {
    main: profiles.filter((p) => !old(p)).sort((a, b) => Number(inUse(b)) - Number(inUse(a)) || byLastUse(a, b)),
    leftovers: profiles.filter(old).sort(byLastUse),
  };
}

/** A recorded place (host + path) as an address to open; null when it is not one. */
function urlOfTarget(target: string): string | null {
  const a = target ? addressOf(target) : null;
  return a && "url" in a && !a.url.startsWith(GOOGLE_SEARCH) ? a.url : null;
}

/** Host + path, with every name of this machine read as one. */
function placeKey(url: string): string {
  const u = new URL(url);
  const host = LOCAL_HOST_RE.test(u.hostname) ? "local" : u.hostname;
  return `${host}:${u.port}${u.pathname.replace(/\/$/, "")}`;
}

export function startPlaces(recentUrls: readonly string[], places: readonly { target: string; count: number }[]): StartPlace[] {
  const often = [...places].sort((a, b) => b.count - a.count).map((p) => urlOfTarget(p.target));
  const found = new Map<string, StartPlace>();
  for (const raw of [...recentUrls, ...often]) {
    const url = raw ? recentForm(raw) : null;
    if (!url || found.has(placeKey(url))) continue;
    found.set(placeKey(url), { url, label: siteName(url) });
  }
  return [...found.values()].slice(0, MAX_PLACES);
}

/** The Start bar's profile menu, last used first. */
export function profileChoices(profiles: readonly ProfileView[], sessions: readonly BrowserSession[], managers: readonly ManagerFields[], now: number): ProfileChoice[] {
  return [...profiles].sort(byLastUse).map((p) => {
    const busy = inUseText(p, managers, sessions);
    return { name: p.name, inUse: busy !== null, line: busy ? BROWSER_SMART_SAY().opensCopy(busy) : profileLine(p, managers, sessions, now) };
  });
}

export function recentCards(recent: readonly RecentPage[], managers: readonly ManagerFields[], now: number): RecentCard[] {
  return recent.map((r) => ({
    session: r.session, profile: r.profile, thumb: r.thumb,
    name: siteName(r.target), who: capital(whoDrove(r.by, r.agent, managers)), when: agoOf(r.at, now) ?? "",
    outcome: r.outcome, outcomeText: outcomeLabel(r.outcome),
    url: urlOfTarget(r.target),
    history: `#/browser?tab=history&open=${encodeURIComponent(r.session)}`,
  }));
}
