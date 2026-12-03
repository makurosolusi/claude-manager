import { parseBaseUrl, tokenReuseProblem } from "../../claude/connection.parse.ts";
import type { ConnectionMode, ConnectionView } from "../../claude/connection.store.ts";

// Pure draft logic of the Connection card (kept out of the component so it is testable without a DOM).

export interface Draft { mode: ConnectionMode; baseUrl: string; token: string }
export const NOTE = "Only for chats started from claude-manager. Claude in your terminal is unchanged.";
export const TOKEN_NOTE = "Tools Claude runs for you (such as shell commands) can read this token from their environment.";
export const API_KEY_NOTE = "ANTHROPIC_API_KEY is set in the environment, so Claude Code uses it instead of your Claude login.";
export const APPLIES_NEW = "Applies to new chats. Chats already running keep the connection they started with.";

export const draftOf = (v: ConnectionView): Draft => ({ mode: v.mode, baseUrl: v.baseUrl ?? "", token: "" });

/** Why the draft's URL is not usable, or null (also null while empty: the field is only required for Custom API). */
export function urlProblem(url: string): string | null {
  if (!url.trim()) return null;
  try {
    parseBaseUrl(url);
    return null;
  } catch (err) {
    return (err as Error).message.replace(/^baseUrl: /, "");
  }
}

/** True when the draft differs from what is saved. */
export const isDirty = (v: ConnectionView, d: Draft): boolean =>
  d.mode !== v.mode || (d.mode === "custom" && (d.token !== "" || (d.baseUrl.trim() !== (v.baseUrl ?? "") && (d.baseUrl.trim() !== "" || v.baseUrl !== null))));

/** What blocks Save, or null. Custom API needs a valid URL and a token (typed now or already saved). */
export function blocker(v: ConnectionView, d: Draft): string | null {
  if (d.mode !== "custom") return urlProblem(d.baseUrl);
  if (!d.baseUrl.trim()) return "Enter the base URL";
  return urlProblem(d.baseUrl) ?? (d.token || (v.tokenSet && !hostChanged(v, d)) ? null : hostChanged(v, d) && v.tokenSet ? "Enter the token again for the new host" : "Enter the auth token");
}

/** True when a saved token exists but the draft URL points at another host: the token must be typed again. */
export const hostChanged = (v: ConnectionView, d: Draft): boolean => v.tokenSet && tokenReuseProblem(d.baseUrl.trim() || undefined, v.baseUrl ?? undefined) !== null;

/** The PUT body: a URL only when it is set, a token only when one was typed (omitted = keep the saved one). */
export function payload(d: Draft): Record<string, unknown> {
  if (d.mode === "account") return { mode: "account" };
  return { mode: d.mode, ...(d.baseUrl.trim() ? { baseUrl: d.baseUrl.trim() } : {}), ...(d.token ? { token: d.token } : {}) };
}

/** "Saved · ends in abcd", or just "Saved" when the token is too short to show a tail. */
export const savedText = (v: ConnectionView): string => (v.tokenLast4 ? `Saved · ends in ${v.tokenLast4}` : "Saved");
