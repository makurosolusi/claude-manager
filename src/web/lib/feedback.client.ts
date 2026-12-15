import type { DeviceRole, FeedbackView, GeneratedTokens, QueueReason, QueueStatus, SendNowResult, TestCode, TestResult, TestWhich } from "../../feedback/feedback.view.types.ts";
import type { ApplyAnswer, UrlResult } from "../../feedback/feedback.remotes.ts";
import { useEffect, useState } from "react";
import { ApiWriteError, getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { fmtDuration, plural } from "@/lib/format.ts";

// Client of /api/feedback (src/server/feedback.api.ts) and the plain-words rules of Settings › Feedback and its banner.
// No function here keeps a token: a typed token goes straight into one PUT or Test body; Generate's lines live only in the
// component that shows them once.

export type { ApplyAnswer, UrlResult, DeviceRole, FeedbackView, GeneratedTokens, SendNowResult, TestResult, TestWhich };
/** What Enroll answers: how many reports went out and what still waits. */
export interface EnrollAnswer { enrolled: boolean; sent: number; queue: QueueStatus }
export type TokenWhich = "device" | "admin";
export const FEEDBACK_API = "/api/feedback";
const ANY = "*";
const FORBIDDEN = 403;
const CONFLICT = 409;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
/** How often the dashboard banner re-reads the queue while the tab is visible. */
export const FEEDBACK_POLL_MS = 60_000;
export const TOKEN_CLI: Record<TokenWhich, string> = { device: "claude-manager secret set cm-feedback-token", admin: "claude-manager secret set cm-feedback-admin" };

/** How the read reaches the server; tests pass their own. */
export interface ReadIo { fetch: (url: string, init: RequestInit) => Promise<Response>; token: () => Promise<string | null> }
const pageIo: ReadIo = { fetch: (url, init) => fetch(url, init), token: async () => (getSession() ?? (await loadSession())).token };

/** GET /api/feedback with the page token (the server treats this read as owner-only). */
export async function getFeedback(signal?: AbortSignal, io: ReadIo = pageIo): Promise<FeedbackView> {
  const once = async () => {
    const token = await io.token();
    return io.fetch(FEEDBACK_API, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN && io === pageIo) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown };
    throw new ApiWriteError("GET", FEEDBACK_API, res.status, typeof err.error === "string" ? err.error : res.statusText, typeof err.code === "string" ? err.code : undefined);
  }
  return (await res.json()) as FeedbackView;
}

/** The feedback view, re-read whenever `tick` changes. */
export function useFeedback(tick: number): { data: FeedbackView | undefined; error: Error | undefined } {
  const [state, setState] = useState<{ data: FeedbackView | undefined; error: Error | undefined }>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getFeedback(ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [tick]);
  return state;
}

export const putFeedbackToken = (which: TokenWhich, token: string) => sendJson<{ saved: boolean }>("PUT", `${FEEDBACK_API}/token`, { which, token }, ANY);
export const removeFeedbackToken = (which: TokenWhich) => sendJson<{ removed: boolean }>("DELETE", `${FEEDBACK_API}/token?which=${which}`, undefined, ANY);
export const runFeedbackTest = (which: TestWhich) => sendJson<TestResult>("POST", `${FEEDBACK_API}/test`, { which }, ANY);
export const sendQueuedNow = () => sendJson<SendNowResult>("POST", `${FEEDBACK_API}/send`, {}, ANY);
export const generateFeedbackTokens = (replace: boolean) => sendJson<GeneratedTokens>("POST", `${FEEDBACK_API}/generate`, { replace }, ANY);
export const applyToAllRemotes = () => sendJson<ApplyAnswer>("POST", `${FEEDBACK_API}/remotes/apply`, {}, ANY);
/** Gives every remote this computer's saved feedback server (or the default when none is saved). */
export const urlToAllRemotes = () => sendJson<{ results: UrlResult[] }>("POST", `${FEEDBACK_API}/remotes/url`, {}, ANY);
/** Enrolls this computer with the server; the answer never holds a token. */
export const enrollDevice = () => sendJson<EnrollAnswer>("POST", `${FEEDBACK_API}/enroll`, {}, ANY);
/** Enrolls one remote and pushes its token over ssh: `results` says how it went, `line` is a server env line to show once (old server). */
export const enrollRemote = (node: string) => sendJson<ApplyAnswer>("POST", `${FEEDBACK_API}/enroll`, { node }, ANY);
/** Sets the wanted role of one remote and pushes it over ssh: `results` says whether the push worked. */
export const setRemoteRole = (node: string, role: DeviceRole) => sendJson<ApplyAnswer & { node: string; role: DeviceRole }>("PUT", `${FEEDBACK_API}/role`, { node, role }, ANY);
export const markNoticeSeen = () => sendJson<{ ok: boolean }>("POST", `${FEEDBACK_API}/notice/seen`, {}, ANY);

/** True when Generate refused because tokens already exist: the page then asks before replacing them. */
export const tokensExist = (err: unknown): boolean => err instanceof ApiWriteError && err.status === CONFLICT && err.path.endsWith("/generate");

const WHO: Record<TestWhich, string> = { url: "The server", device: "The device token", admin: "The admin token" };

/** A Test answer in plain words, with what to do next. */
export function testText(which: TestWhich, r: Pick<TestResult, "code">): { tone: "success" | "danger" | "warning"; text: string } {
  const texts: Record<TestCode, string> = {
    ok: which === "url" ? "The server is up and answering." : `${WHO[which]} works: the server accepted it.`,
    "no-token": `No ${which} token is saved yet. Paste one above, or use Generate in the guide below.`,
    unauthorized: "The server doesn't know this token. Put the lines from Generate into the server env and restart it, then test again.",
    "wrong-role": which === "admin" ? "This is a device token, not the admin token. Paste the admin token here." : "This is the admin token, not a device token. Paste this computer's device token here.",
    "rate-limited": "The server is busy with too many requests from this computer. Wait a minute, then test again.",
    unreachable: "Can't reach the server. Check the address, this computer's internet connection, or a firewall or VPN.",
    "bad-url": "This server address can't be used. It must start with https:// (http:// only for this computer).",
    "server-error": "The server answered with an error. Check that it is running and up to date, then test again.",
  };
  return { tone: r.code === "ok" ? "success" : r.code === "rate-limited" || r.code === "no-token" ? "warning" : "danger", text: texts[r.code] };
}

/** Why queued reports wait, in plain words. */
export const REASON_TEXT: Record<QueueReason, string> = {
  "no-token": "No device token is saved on this computer.",
  unauthorized: "The server doesn't know this computer's device token.",
  "rate-limited": "The server asked this computer to slow down.",
  unreachable: "The feedback server can't be reached.",
  "bad-url": "The feedback server address can't be used.",
  "server-error": "The feedback server answered with an error.",
};

/** The fix for each reason, shown under it. */
export const REASON_FIX: Record<QueueReason, string> = {
  "no-token": "Open Settings › Feedback and paste the device token, or press Generate in the guide there.",
  unauthorized: "Put the lines from Generate into the server env and restart it, then press Send now.",
  "rate-limited": "Nothing to do: they are sent again automatically.",
  unreachable: "Check the server address and this computer's internet connection, then press Test.",
  "bad-url": "Correct the server address in Settings › Feedback: it must start with https:// (http:// only for this computer).",
  "server-error": "Check the feedback server is running, then press Send now.",
};

/** "in 3m" / "now" for the next retry. */
export const nextRetryText = (nextAt: number | null, now: number): string | null =>
  nextAt === null ? null : nextAt <= now ? "now" : `in ${fmtDuration(nextAt - now)}`;

/** What the banner's one button does: enroll this computer, or open Settings (at the address, or at the setup). */
export type BannerAction = { kind: "enroll"; label: "Enroll this computer" } | { kind: "setup"; label: "Set up feedback" } | { kind: "address"; label: "Fix the address" };

const BANNER_WHY: Partial<Record<QueueReason, string>> = {
  "no-token": "This computer has no key to send them.",
  unauthorized: "The server doesn't know this computer.",
  "bad-url": "The server address can't be used.",
};

/**
 * The dashboard banner: only where reports wait for a reason this computer can fix itself, with ONE action.
 * A reporter node without a token shows nothing (its admin computer adopts the queue); slow or unreachable servers fix themselves.
 */
export function bannerOf(view: Pick<FeedbackView, "queue" | "admin" | "isNode"> | undefined): { text: string; action: BannerAction } | null {
  const q = view?.queue;
  if (!view || !q || q.waiting === 0 || q.reason === null || !(q.reason in BANNER_WHY)) return null;
  const text = `${plural(q.waiting, "feedback report")} waiting. ${BANNER_WHY[q.reason]}`;
  if (q.reason === "bad-url") return { text, action: { kind: "address", label: "Fix the address" } };
  if (view.admin.set) return { text, action: { kind: "enroll", label: "Enroll this computer" } };
  if (view.isNode) return null;
  return { text, action: { kind: "setup", label: "Set up feedback" } };
}

/** One line for when the server can't enroll computers yet (an old server answers 404): the manual way is Generate. */
export const ENROLL_FALLBACK = "This server can't enroll computers yet. Press Generate tokens in Settings › Feedback instead.";

/** True when enrolling failed because the server (or this dashboard) has no enroll endpoint. */
export const enrollMissing = (err: unknown): boolean => err instanceof ApiWriteError && (err.code === "enroll-unsupported" || err.status === NOT_FOUND);

/** The one-time notice after waiting reports went out. */
export const deliveredText = (count: number): string => `${plural(count, "waiting report")} delivered to the feedback server.`;

/** A failed call as the owner should read it: what happened and what to do next, never the raw server text. */
export function failureText(err: unknown): string {
  if (!(err instanceof ApiWriteError)) return "The dashboard couldn't be reached. Check that claude-manager is running, then try again.";
  if (err.code === "loopback-url") return "The saved server is a localhost address, which on a remote would mean the remote itself. Save a public https address, then press Use on all remotes.";
  if (err.code === "local-only") return "Set up feedback on the computer that runs claude-manager, or through your own ssh tunnel.";
  if (err.status === CONFLICT && !err.path.endsWith("/generate")) return "Only you can change feedback tokens, from this page. An agent can't do it for you.";
  if (err.status === BAD_REQUEST && err.path.endsWith("/generate")) return "Two devices (this computer or remotes) have names that become the same device name. Rename one remote, then press Generate again.";
  if (err.status === BAD_REQUEST && err.path.includes("/token")) return "That doesn't look like a feedback token: 16 or more letters, digits or - _ . with no spaces, commas or colons.";
  if (err.status === FORBIDDEN) return "This dashboard can't change feedback settings. Open it on the computer that runs claude-manager.";
  return "Something went wrong on this computer. Try again; if it keeps failing, run claude-manager doctor.";
}
