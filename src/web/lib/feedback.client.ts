import type { FeedbackView, InboxDetail, InboxItem, InboxRow, QueueReason, SendNowResult, TestResult, TestWhich } from "../../feedback/feedback.view.types.ts";
import type { UrlResult } from "../../feedback/feedback.remotes.ts";
import { useEffect, useState } from "react";
import { ApiWriteError, getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { fmtDuration } from "@/lib/format.ts";

// Client of /api/feedback (src/server/feedback.api.ts) and the plain-words rules of Settings › Feedback and its banner.
// No function here keeps a token: a typed token goes straight into one PUT or Test body; the inbox is read through the local
// server, so the reader token never reaches the page.

export type { UrlResult, FeedbackView, InboxDetail, InboxItem, InboxRow, SendNowResult, TestResult, TestWhich };
export type InboxAction = "take" | "release" | "resolve";
export const FEEDBACK_API = "/api/feedback";
export const INBOX_API = `${FEEDBACK_API}/inbox`;
export const INBOX_ITEM_API = `${INBOX_API}/item`;
export const ASK_API = `${FEEDBACK_API}/ask`;
const ANY = "*";
const FORBIDDEN = 403;
const CONFLICT = 409;
const BAD_REQUEST = 400;
/** How often the banner and the inbox re-read while the tab is visible. */
export const FEEDBACK_POLL_MS = 60_000;
export const READER_CLI = "claude-manager secret set cm-feedback-reader";

/** How a read reaches the server; tests pass their own. */
export interface ReadIo { fetch: (url: string, init: RequestInit) => Promise<Response>; token: () => Promise<string | null> }
const pageIo: ReadIo = { fetch: (url, init) => fetch(url, init), token: async () => (getSession() ?? (await loadSession())).token };

/** A GET of a local feedback route with the page token (the server treats these reads as owner-only). */
async function readJson<T>(path: string, signal: AbortSignal | undefined, io: ReadIo): Promise<T> {
  const once = async () => {
    const token = await io.token();
    return io.fetch(path, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN && io === pageIo) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown };
    throw new ApiWriteError("GET", path.split("?")[0]!, res.status, typeof err.error === "string" ? err.error : res.statusText, typeof err.code === "string" ? err.code : undefined);
  }
  return (await res.json()) as T;
}

/** GET /api/feedback. */
export const getFeedback = (signal?: AbortSignal, io: ReadIo = pageIo): Promise<FeedbackView> => readJson<FeedbackView>(FEEDBACK_API, signal, io);

/** GET /api/feedback/inbox: the reports for the projects of this computer with their folder, manager and ask, optionally one status only. */
export async function getInbox(status: string, signal?: AbortSignal, io: ReadIo = pageIo): Promise<InboxRow[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  const body = await readJson<InboxRow[] | { items: InboxRow[] }>(`${INBOX_API}${query}`, signal, io);
  return Array.isArray(body) ? body : body.items;
}

/** GET /api/feedback/inbox/item?id=N: one report in full (text, repeats, comments). */
export const getItem = (id: number, signal?: AbortSignal, io: ReadIo = pageIo): Promise<InboxDetail> =>
  readJson<InboxDetail>(`${INBOX_ITEM_API}?id=${encodeURIComponent(String(id))}`, signal, io);

/** POST /api/feedback/ask: sends one report to the manager of its project. A 409 `no-manager` carries the folder. */
export const askManager = (id: number) => sendJson<{ managerId: string; managerName: string | null; uuid: string }>("POST", ASK_API, { id }, ANY);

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

/** How many reports are new, re-read whenever `tick` changes; undefined until the first answer. */
export const useNewCount = (tick: number): number | undefined => useFeedback(tick).data?.newCount;

export const putReaderToken = (token: string) => sendJson<{ saved: boolean }>("PUT", `${FEEDBACK_API}/token`, { which: "reader", token }, ANY);
export const removeReaderToken = () => sendJson<{ removed: boolean }>("DELETE", `${FEEDBACK_API}/token?which=reader`, undefined, ANY);
export const runFeedbackTest = (which: TestWhich) => sendJson<TestResult>("POST", `${FEEDBACK_API}/test`, { which }, ANY);
export const sendQueuedNow = () => sendJson<SendNowResult>("POST", `${FEEDBACK_API}/send`, {}, ANY);
/** Take, release or resolve one inbox item; `note` is sent with resolve. */
export const actOnItem = (id: number, action: InboxAction, note?: string) => sendJson<{ item?: InboxItem }>("POST", INBOX_API, { id, action, ...(note ? { note } : {}) }, ANY);
/** Gives every remote this computer's saved feedback server (or the default when none is saved). */
export const urlToAllRemotes = () => sendJson<{ results: UrlResult[] }>("POST", `${FEEDBACK_API}/remotes/url`, {}, ANY);

/** A Test answer in plain words, with what to do next. */
export function testText(which: TestWhich, r: Pick<TestResult, "code">): { tone: "success" | "danger" | "warning"; text: string } {
  const texts: Record<string, string> = {
    ok: which === "url" ? "The server is up and answering." : "The reader token works: the server accepted it.",
    "no-token": "No reader token is saved. Reports are still sent; the token is only for the inbox.",
    unauthorized: "The server doesn't know this token. Paste it again, or ask whoever runs the server for a new one.",
    "rate-limited": "The server is busy with too many requests from this computer. Wait a minute, then test again.",
    unreachable: "Can't reach the server. Check the address, this computer's internet connection, or a firewall or VPN.",
    "bad-url": "This server address can't be used. It must start with https:// (http:// only for this computer).",
    "server-error": "The server answered with an error. Check that it is running and up to date, then test again.",
  };
  return { tone: r.code === "ok" ? "success" : r.code === "rate-limited" || r.code === "no-token" ? "warning" : "danger", text: texts[r.code] ?? "The test didn't finish. Try again." };
}

/** Why queued reports wait, in plain words. */
export const REASON_TEXT: Record<QueueReason, string> = {
  paused: "The feedback server is not taking reports right now.",
  unauthorized: "The server turned this computer's request down.",
  "rate-limited": "The server asked this computer to slow down.",
  unreachable: "The feedback server can't be reached.",
  "bad-url": "The feedback server address can't be used.",
  "server-error": "The feedback server answered with an error.",
};

/** The fix for each reason, shown under it. */
export const REASON_FIX: Record<QueueReason, string> = {
  paused: "Nothing to do: they are sent again automatically.",
  unauthorized: "An old server may need an update. Press Send now to try again.",
  "rate-limited": "Nothing to do: they are sent again automatically.",
  unreachable: "They are sent again automatically. Check the server address and the internet connection, then press Test.",
  "bad-url": "Correct the server address in Settings › Feedback: it must start with https:// (http:// only for this computer).",
  "server-error": "They are sent again automatically. Check the feedback server is running, or press Send now.",
};

/** "in 3m" / "now" for the next retry. */
export const nextRetryText = (nextAt: number | null, now: number): string | null =>
  nextAt === null ? null : nextAt <= now ? "now" : `in ${fmtDuration(nextAt - now)}`;

/** The dashboard banner: only for a server address that can't be used (the one thing waiting can't fix itself). */
export function bannerOf(view: Pick<FeedbackView, "queue"> | undefined): { text: string; fix: string } | null {
  if (view?.queue.reason !== "bad-url") return null;
  return { text: REASON_TEXT["bad-url"], fix: REASON_FIX["bad-url"] };
}

/** A failed call as the owner should read it: what happened and what to do next, never the raw server text. */
export function failureText(err: unknown): string {
  if (!(err instanceof ApiWriteError)) return "The dashboard couldn't be reached. Check that claude-manager is running, then try again.";
  if (err.code === "loopback-url") return "The saved server is a localhost address, which on a remote would mean the remote itself. Save a public https address, then press Use on all remotes.";
  if (err.code === "local-only") return "Set up feedback on the computer that runs claude-manager, or through your own ssh tunnel.";
  if (err.status === CONFLICT) return "Only you can change feedback settings, from this page. An agent can't do it for you.";
  if (err.status === BAD_REQUEST && err.path.includes("/token")) return "That doesn't look like a feedback token: 16 or more letters, digits or - _ . with no spaces, commas or colons.";
  if (err.status === FORBIDDEN) return "This dashboard can't change feedback settings. Open it on the computer that runs claude-manager.";
  return "Something went wrong on this computer. Try again; if it keeps failing, run claude-manager doctor.";
}

/** A failed inbox action: the server's own words for "taken by X" and "not your project", plain text otherwise. */
export function inboxFailureText(err: unknown): string {
  if (err instanceof ApiWriteError && (err.status === CONFLICT || err.status === FORBIDDEN) && err.serverMessage) return err.serverMessage;
  if (err instanceof ApiWriteError && err.status === 401) return "The server doesn't accept the reader token. Paste a new one above.";
  return failureText(err);
}
