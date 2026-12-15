import type { SessionRec } from "../../browser/browser.types.ts";
import type { ProfileInfo } from "../../browser/browser.profiles.ts";
import type { RowStatus } from "./managers.status.ts";
import { fmtRelative } from "./format.ts";

// Pure view logic of the Browser page: what a tile says, how a stage click becomes a page coordinate, what the owner's input looks like on the wire.

/** A session as `bevent` and GET /api/browser/sessions send it: the stored record plus when the owner's control ends by itself (epoch ms, null while the agent holds it or someone is still watching). */
export type BrowserSession = SessionRec & { handBackAt?: number | null; needsYou?: { reason: string; at: number } | null };

/** Why the agent waits for the owner to take over, or null: nothing asked, or the owner already holds it. */
export const needsYouReason = (s: Pick<BrowserSession, "attention" | "control" | "headed">): string | null => (s.attention && s.control !== "owner" && !s.headed ? s.attention : null);

/** One `bframe`: a base64 JPEG and the page size it was taken at. */
export interface BrowserFrame { id: string; data: string; w: number; h: number }

/** One `berror`: why a subscribe, input or control request was refused. */
export interface BrowserError { id: string; error: string; status: number }

/** `thumb` = low rate for the grid, `stage` = every frame for the one enlarged view. */
export type ViewMode = "thumb" | "stage";

/** Input the stage relays to the page (agent-browser stream format); `input_text` is a paste, typed one character at a time by the server. */
export type StageInput =
  | { type: "input_mouse"; eventType: "mousePressed" | "mouseReleased" | "mouseMoved"; x: number; y: number; button: "left" | "middle" | "right"; clickCount: number }
  | { type: "input_mouse"; eventType: "mouseWheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "input_keyboard"; eventType: "keyDown" | "keyUp"; key: string; text?: string }
  | { type: "input_text"; text: string };

/** List endpoints answer an array or `{ sessions }` / `{ profiles }`. */
function listOf<T>(body: unknown, key: string): T[] {
  if (Array.isArray(body)) return body as T[];
  const inner = (body as Record<string, unknown> | null | undefined)?.[key];
  return Array.isArray(inner) ? (inner as T[]) : [];
}
export const sessionsOf = (body: unknown): BrowserSession[] => listOf<BrowserSession>(body, "sessions");
export const profilesOf = (body: unknown): ProfileInfo[] => listOf<ProfileInfo>(body, "profiles");

/** The pill of a tile: a login window beats everything, then the owner holding it, then the agent asking for the owner. */
export function statusOf(s: Pick<BrowserSession, "headed" | "control" | "attention">): RowStatus {
  if (s.headed) return { key: "working", label: "Login window", tone: "info" };
  if (s.control === "owner") return { key: "paused", label: "Paused", tone: "neutral" };
  if (s.attention) return { key: "needs_you", label: "Needs you", tone: "warning", reason: s.attention };
  return { key: "working", label: "Working", tone: "success" };
}

/** "admin", or "admin (copy)" when the profile was busy and the session uses a copy. */
export const profileLabel = (s: Pick<BrowserSession, "profile" | "clone">): string => (s.clone ? `${s.profile} (copy)` : s.profile);

/** Shown on a copy's badge: Chrome writes cookies lazily. */
export const COPY_HINT = "This is a copy of a profile that was in use. Logins made in the last minute or so may be missing.";

/** Mm:ss until the hand back, or null when none is pending. */
export function handBackText(at: number | null | undefined, now: number): string | null {
  if (typeof at !== "number") return null;
  const left = Math.max(0, Math.ceil((at - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** Why a profile cannot be deleted right now, or null when it can. */
export function deleteBlock(p: ProfileInfo, sessions: readonly BrowserSession[]): string | null {
  const live = sessions.find((s) => s.profile === p.name);
  if (live) return `In use by ${live.owner.agent} (${live.id}). Close that session first.`;
  return p.heldBy ? `In use by ${p.heldBy}. Close that session first.` : null;
}

/** "Last login 5m ago", or "Never logged in" for a profile nobody has logged into yet. */
export const lastLoginText = (p: Pick<ProfileInfo, "lastLoginAt">, now: number): string => (p.lastLoginAt ? `Last login ${fmtRelative(p.lastLoginAt, now)}` : "Never logged in");

/** The stage image is shown at another size than the page frame: map a point on the image to the frame's w×h. */
export function scalePoint(client: { x: number; y: number }, rect: { left: number; top: number; width: number; height: number }, frame: { w: number; h: number }): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const at = (v: number, from: number, size: number, to: number) => Math.min(to - 1, Math.max(0, Math.round(((v - from) / size) * to)));
  return { x: at(client.x, rect.left, rect.width, frame.w), y: at(client.y, rect.top, rect.height, frame.h) };
}

const BUTTONS = ["left", "middle", "right"] as const;

/** A mouse event on the stage image as page input. */
export function mouseInput(kind: "mousePressed" | "mouseReleased" | "mouseMoved", p: { x: number; y: number }, button = 0, detail = 1): StageInput {
  return { type: "input_mouse", eventType: kind, x: p.x, y: p.y, button: BUTTONS[button] ?? "left", clickCount: Math.max(1, detail) };
}

export const wheelInput = (p: { x: number; y: number }, deltaX: number, deltaY: number): StageInput => ({ type: "input_mouse", eventType: "mouseWheel", x: p.x, y: p.y, deltaX, deltaY });

/** A key on the stage as page input; printable keys carry their text. Esc is not sent: it closes the stage. */
export function keyInput(eventType: "keyDown" | "keyUp", e: { key: string; ctrlKey?: boolean; metaKey?: boolean }): StageInput | null {
  if (e.key === "Escape") return null;
  const text = e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : undefined;
  return text === undefined ? { type: "input_keyboard", eventType, key: e.key } : { type: "input_keyboard", eventType, key: e.key, text };
}

/** A paste as page input; null for an empty clipboard. */
export const pasteInput = (text: string): StageInput | null => (text ? { type: "input_text", text } : null);

/** Command an agent runs to start a session; shown on the empty page. */
export const OPEN_COMMAND = "claude-manager browser open <url> --profile <name>";
