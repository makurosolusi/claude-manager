import type { SessionRec } from "../../browser/browser.types.ts";
import type { Anomaly, SessionSignals } from "../../browser/browser.signals.ts";
import type { ProfileInfo } from "../../browser/browser.profiles.ts";
import type { BrowserKeyCommand } from "../../server/managers.types.ts";
import type { RowStatus } from "./managers.status.ts";
import { activityStatus } from "./browser.activity.ts";
import { fmtRelative } from "./format.ts";
import { liveCallName, type ManagerFields } from "./browser.who.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    loginWindow: "Login window", loggingIn: "Logging in", yours: "Yours", needsYou: "Needs you", paused: "Paused", working: "Working",
    live: (n: number) => (n ? `${n} live` : "none live"),
    waits: (n: number) => `${n} ${n === 1 ? "needs" : "need"} you`,
    profiles: (n: number) => (n ? `${n} ${n === 1 ? "profile" : "profiles"}` : "no profiles"),
    you: "You", yourBrowser: "Your browser", whose: (name: string) => `${name}'s browser`,
    startedByYou: "Started by you", startedBy: (name: string) => `Started by ${name}`, attached: (name: string) => `${name} attached`,
    copyOf: (profile: string) => `${profile} (copy)`,
    copyHint: "This is a copy of a profile that was in use. Logins made in the last minute or so may be missing.",
    inUseLive: (who: string | null) => `In use by ${who ?? "you"}. End that session on the Live tab first.`,
    inUse: (who: string) => `In use by ${who}. End that session first.`,
    lastLogin: (ago: string) => `Last login ${ago}`, neverLoggedIn: "Never logged in",
  },
  {
    loginWindow: "Jendela login", loggingIn: "Sedang login", yours: "Milik Anda", needsYou: "Menunggu Anda", paused: "Dijeda", working: "Bekerja",
    live: (n) => (n ? `${n} terbuka` : "tidak ada yang terbuka"),
    waits: (n) => `${n} menunggu Anda`,
    profiles: (n) => (n ? `${n} profil` : "belum ada profil"),
    you: "Anda", yourBrowser: "Browser Anda", whose: (name) => `Browser ${name}`,
    startedByYou: "Dimulai oleh Anda", startedBy: (name) => `Dimulai oleh ${name}`, attached: (name) => `dipakai ${name}`,
    copyOf: (profile) => `${profile} (salinan)`,
    copyHint: "Ini salinan dari profil yang sedang dipakai. Login sekitar semenit terakhir mungkin belum ikut.",
    inUseLive: (who) => `Sedang dipakai ${who ?? "Anda"}. Akhiri dulu sesi itu di tab Langsung.`,
    inUse: (who) => `Sedang dipakai ${who}. Akhiri dulu sesi itu.`,
    lastLogin: (ago) => `Login terakhir ${ago}`, neverLoggedIn: "Belum pernah login",
  },
);

// Pure view logic of the Browser page: what a tile says, how a stage click becomes a page coordinate, what the owner's input looks like on the wire.

/**
 * A session as `bevent` and GET /api/browser/sessions send it: the stored record plus when the owner's control ends by itself
 * (epoch ms, null while the agent holds it or someone is still watching). The server always sets startedBy/attached/login (v2).
 */
export type BrowserSession = SessionRec & {
  handBackAt?: number | null;
  needsYou?: { reason: string; at: number } | null;
  /** The chat that opened or uses the session, signals and badges: only in the pushed list (the plain GET leaves them out). */
  chat?: string | null;
  signals?: SessionSignals | null;
  anomalies?: Anomaly[];
  /** The video of the right-hand panel (video.widget.ts): not listed or counted as a browser. */
  video?: boolean;
};

/**
 * Why the agent waits for the owner, or null. On an agent's browser the owner taking over answers it. On the owner's
 * browser the owner holds control from the start, so an attached agent's request shows until it is withdrawn (it waits for the hand-over).
 */
export function needsYouReason(s: Pick<BrowserSession, "attention" | "control" | "headed" | "startedBy" | "attached">): string | null {
  if (!s.attention || s.headed) return null;
  return s.control !== "owner" || (s.startedBy === "owner" && s.attached) ? s.attention : null;
}

/** One `bframe`: a base64 JPEG, the page size it was taken at and the broker's rising frame number (acked with `back`). */
export interface BrowserFrame { id: string; seq?: number; data: string; w: number; h: number }

/** One tab of a session, as `bstate` lists it. */
export interface BrowserTab { id: string; title: string; url: string; active: boolean }

/** One `bstate`: where the session is and whether its stream is up. */
export interface BrowserState { id: string; url: string; tabs: BrowserTab[]; stream: "connecting" | "live" | "ended"; loading: boolean }

/** One `berror`: why a subscribe, input or control request was refused. */
export interface BrowserError { id: string; error: string; status: number }

/** `thumb` = low rate for the grid, `stage` = every frame for the one enlarged view. */
export type ViewMode = "thumb" | "stage";

/** A CDP mouse button; "none" for a move with no button held and for the wheel. */
export type MouseButton = "left" | "middle" | "right" | "none";

/** Input the canvas relays to the page (agent-browser stream format); `input_insert_text` is a paste, inserted at once. */
export type StageInput =
  | { type: "input_mouse"; eventType: "mousePressed" | "mouseReleased" | "mouseMoved"; x: number; y: number; button: MouseButton; clickCount: number; modifiers: number }
  | { type: "input_mouse"; eventType: "mouseWheel"; x: number; y: number; button: "none"; clickCount: 0; deltaX: number; deltaY: number; modifiers: number }
  | { type: "input_keyboard"; eventType: "keyDown" | "rawKeyDown" | "keyUp" | "char"; key: string; code: string; text?: string; windowsVirtualKeyCode: number; modifiers: number; commands?: BrowserKeyCommand[] }
  | { type: "input_insert_text"; text: string };
/** What a `btab` asks for: show a tab, open a blank one, close one (`tab` is the "tN" id of switch and close). */
export type TabAction = "switch" | "new" | "close";

/** One `bdialog` that opens: the page's own alert, confirm, prompt or leave-page question. `prompt` is the default text of a prompt. */
export interface BrowserDialogOpen { id: string; kind: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; prompt?: string }
/** One `bdialog` that closes (answered here, by the agent or by the page). */
export interface BrowserDialogClosed { id: string; closed: true }
export type BrowserDialogMsg = BrowserDialogOpen | BrowserDialogClosed;

/** One `bchooser`: the page opened a file chooser (`multiple` = it takes several files), or it is gone. */
export type BrowserChooserMsg = { id: string; multiple: boolean } | { id: string; closed: true };
/** One `bdownloads`: how many files the page has downloaded so far. */
export interface BrowserDownloadsMsg { id: string; count: number }
/** One downloaded file as `GET .../downloads` lists it. */
export interface BrowserDownload { name: string; size: number; mtime: number }

/** One `bclip`: the page's selected text, answering a `bcopy`. */
export interface BrowserClip { id: string; text: string }

/** One `bopres`: whether a tab, copy, dialog or resize request worked, and why not. */
export interface BrowserOpResult { id: string; op: "tab" | "copy" | "dialog" | "resize"; ok: boolean; error?: string }

/** What a `bnav` asks the page to do. */
export type NavAction = "back" | "forward" | "reload" | "goto";

/** One `bnavres` (server to client): whether the navigation was accepted, and why not. */
export interface BrowserNavResult { id: string; ok: boolean; error?: string }

export { addressOf, NAV_REFUSED } from "./browser.address.ts";

/** List endpoints answer an array or `{ sessions }` / `{ profiles }`. */
function listOf<T>(body: unknown, key: string): T[] {
  if (Array.isArray(body)) return body as T[];
  const inner = (body as Record<string, unknown> | null | undefined)?.[key];
  return Array.isArray(inner) ? (inner as T[]) : [];
}
/** The sessions that are browsers to the owner: all but the panel's video. */
export const withoutVideo = (sessions: readonly BrowserSession[]): BrowserSession[] => sessions.filter((s) => !s.video);
export const sessionsOf = (body: unknown): BrowserSession[] => withoutVideo(listOf<BrowserSession>(body, "sessions"));
export const profilesOf = (body: unknown): ProfileInfo[] => listOf<ProfileInfo>(body, "profiles");

/** The pill of a tile: a login window beats everything, then the owner's own browser, then the agent asking for the owner, then the owner holding it. */
export function statusOf(s: Pick<BrowserSession, "headed" | "control" | "attention" | "startedBy" | "attached" | "login"> & Partial<Pick<BrowserSession, "createdAt" | "signals">>, now?: number): RowStatus {
  const t = SAY();
  if (s.headed) return { key: "working", label: t.loginWindow, tone: "info", act: null };
  if (s.login) return { key: "working", label: t.loggingIn, tone: "info", act: null };
  if (stageMode(s) === "own") return { key: "working", label: t.yours, tone: "info", act: null };
  const needs = needsYouReason(s);
  if (needs) return { key: "needs_you", label: t.needsYou, tone: "warning", reason: needs };
  if (s.control === "owner") return { key: "paused", label: t.paused, tone: "neutral" };
  const status: RowStatus = now === undefined ? { key: "working", label: t.working, tone: "success" } : activityStatus(s, now);
  return status.key === "working" ? { ...status, act: "web" } : status;
}

/** The page's summary line: "2 live · 1 needs you · 3 profiles" ("none live" and "no profiles" when empty; the needs-you part only when one does). */
export function browserSummary(sessions: readonly Parameters<typeof statusOf>[0][], profiles: number): string {
  const needs = sessions.filter((s) => statusOf(s).key === "needs_you").length;
  const t = SAY();
  return [t.live(sessions.length), needs > 0 && t.waits(needs), t.profiles(profiles)].filter(Boolean).join(" · ");
}

/** How the stage drives a session: `login` (the owner logs in, then Done), `own` (the owner started it and no agent is attached: Close only), `shared` (Take over / Hand back). */
export type StageMode = "login" | "own" | "shared";
export function stageMode(s: Pick<BrowserSession, "startedBy" | "attached" | "login">): StageMode {
  if (s.login) return "login";
  return s.startedBy === "owner" && !s.attached ? "own" : "shared";
}

// `name` below is the driving agent's call name (browser.who.ts liveCallName); without it the agent type is shown.

/** The name on a tile: "You" for a session the owner started, else the agent that started it. */
export const whoOf = (s: Pick<BrowserSession, "startedBy" | "owner">, name = s.owner.agent): string => (s.startedBy === "owner" ? SAY().you : name);

/** "Your browser" or "parrot's browser". */
export const browserName = (s: Pick<BrowserSession, "startedBy" | "owner">, name = s.owner.agent): string => (s.startedBy === "owner" ? SAY().yourBrowser : SAY().whose(name));

/** "Started by you", "Started by parrot", plus "· parrot attached" when an agent uses an owner-started session. */
export function startedByText(s: Pick<BrowserSession, "startedBy" | "owner" | "attached">, name?: string): string {
  const t = SAY();
  const by = s.startedBy === "owner" ? t.startedByYou : t.startedBy(name ?? s.owner.agent);
  return s.attached ? `${by} · ${t.attached(name ?? s.attached.agent)}` : by;
}

/** "admin", or "admin (copy)" when the profile was busy and the session uses a copy. */
export const profileLabel = (s: Pick<BrowserSession, "profile" | "clone">): string => (s.clone ? SAY().copyOf(s.profile) : s.profile);

/** Shown on a copy's badge: Chrome writes cookies lazily. */
export const copyHint = (): string => SAY().copyHint;

/** Mm:ss until the hand back, or null when none is pending. */
export function handBackText(at: number | null | undefined, now: number): string | null {
  if (typeof at !== "number") return null;
  const left = Math.max(0, Math.ceil((at - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** Why a profile cannot be deleted right now, or null when it can. */
export function deleteBlock(p: ProfileInfo, sessions: readonly BrowserSession[], managers: readonly ManagerFields[] = []): string | null {
  const live = sessions.find((s) => s.profile === p.name);
  if (live) return SAY().inUseLive(liveCallName(live, managers) ?? null);
  return p.heldBy ? SAY().inUse(p.heldBy) : null;
}

/** "Last login 5m ago", or "Never logged in" for a profile nobody has logged into yet. */
export const lastLoginText = (p: Pick<ProfileInfo, "lastLoginAt">, now: number): string => (p.lastLoginAt ? SAY().lastLogin(fmtRelative(p.lastLoginAt, now)) : SAY().neverLoggedIn);

/** The stage image is shown at another size than the page frame: map a point on the image to the frame's w×h. */
export function scalePoint(client: { x: number; y: number }, rect: { left: number; top: number; width: number; height: number }, frame: { w: number; h: number }): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const at = (v: number, from: number, size: number, to: number) => Math.min(to - 1, Math.max(0, Math.round(((v - from) / size) * to)));
  return { x: at(client.x, rect.left, rect.width, frame.w), y: at(client.y, rect.top, rect.height, frame.h) };
}

/** A mouse event on the canvas as page input, at a frame point. Moves carry the held button and clickCount 0. */
export function mouseInput(kind: "mousePressed" | "mouseReleased" | "mouseMoved", p: { x: number; y: number }, button: MouseButton = "left", clickCount = 1, modifiers = 0): StageInput {
  return { type: "input_mouse", eventType: kind, x: p.x, y: p.y, button, clickCount: kind === "mouseMoved" ? 0 : Math.max(1, clickCount), modifiers };
}

/** A wheel turn as page input (deltas in pixels). */
export const wheelInput = (p: { x: number; y: number }, deltaX: number, deltaY: number, modifiers = 0): StageInput =>
  ({ type: "input_mouse", eventType: "mouseWheel", x: p.x, y: p.y, button: "none", clickCount: 0, deltaX, deltaY, modifiers });

/** A paste as page input, inserted in one go; null for an empty clipboard. */
export const pasteInput = (text: string): StageInput | null => (text ? { type: "input_insert_text", text } : null);

/** Body of POST /api/browser/sessions: a profile (an existing or a new name), an optional start URL, and whether it is a login. */
export interface OpenRequest { profile: string; url?: string; login?: boolean }

/** The request for the New browser form; the URL is left out when blank. */
export function openRequest(profile: string, url: string, login: boolean): OpenRequest {
  const u = url.trim();
  return { profile: profile.trim(), ...(u ? { url: u } : {}), ...(login ? { login: true } : {}) };
}
