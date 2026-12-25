import type { FeedbackView, InboxDetail, InboxItem, InboxRow, QueueReason, SendNowResult, TestResult, TestWhich } from "../../feedback/feedback.view.types.ts";
import type { UrlResult } from "../../feedback/feedback.remotes.ts";
import { useEffect, useState } from "react";
import { words } from "../../lang/lang.ts";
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

const SAY = words(
  {
    urlOk: "The server is up and answering.",
    readerOk: "The reader token works: the server accepted it.",
    test: {
      "no-token": "No reader token is saved. Reports are still sent; the token is only for the inbox.",
      unauthorized: "The server doesn't know this token. Paste it again, or ask whoever runs the server for a new one.",
      "rate-limited": "The server is busy with too many requests from this computer. Wait a minute, then test again.",
      unreachable: "Can't reach the server. Check the address, this computer's internet connection, or a firewall or VPN.",
      "bad-url": "This server address can't be used. It must start with https:// (http:// only for this computer).",
      "server-error": "The server answered with an error. Check that it is running and up to date, then test again.",
    },
    testUnfinished: "The test didn't finish. Try again.",
    now: "now",
    inTime: (time: string) => `in ${time}`,
    unreached: "The dashboard couldn't be reached. Check that claude-manager is running, then try again.",
    loopback: "The saved server is a localhost address, which on a remote would mean the remote itself. Save a public https address, then press Use on all remotes.",
    localOnly: "Set up feedback on the computer that runs claude-manager, or through your own ssh tunnel.",
    ownerOnly: "Only you can change feedback settings, from this page. An agent can't do it for you.",
    badToken: "That doesn't look like a feedback token: 16 or more letters, digits or - _ . with no spaces, commas or colons.",
    forbidden: "This dashboard can't change feedback settings. Open it on the computer that runs claude-manager.",
    failed: "Something went wrong on this computer. Try again; if it keeps failing, run claude-manager doctor.",
    readerRefused: "The server doesn't accept the reader token. Paste a new one above.",
  },
  {
    urlOk: "Server menyala dan menjawab.",
    readerOk: "Token pembaca berfungsi: server menerimanya.",
    test: {
      "no-token": "Belum ada token pembaca. Laporan tetap dikirim; token hanya untuk inbox.",
      unauthorized: "Server tidak mengenal token ini. Tempel lagi, atau minta token baru ke pengelola server.",
      "rate-limited": "Server sibuk karena terlalu banyak permintaan dari komputer ini. Tunggu semenit, lalu tes lagi.",
      unreachable: "Server tidak bisa dihubungi. Periksa alamatnya, koneksi internet komputer ini, atau firewall dan VPN.",
      "bad-url": "Alamat server ini tidak bisa dipakai. Harus diawali https:// (http:// hanya untuk komputer ini).",
      "server-error": "Server menjawab dengan error. Pastikan server berjalan dan terbaru, lalu tes lagi.",
    },
    testUnfinished: "Tes tidak selesai. Coba lagi.",
    now: "sekarang",
    inTime: (time) => `dalam ${time}`,
    unreached: "Dashboard tidak bisa dihubungi. Pastikan claude-manager berjalan, lalu coba lagi.",
    loopback: "Server yang tersimpan beralamat localhost, yang di remote berarti remote itu sendiri. Simpan alamat https publik, lalu tekan Pakai di semua remote.",
    localOnly: "Atur feedback di komputer yang menjalankan claude-manager, atau lewat tunnel ssh Anda sendiri.",
    ownerOnly: "Hanya Anda yang bisa mengubah pengaturan feedback, dari halaman ini. Agent tidak bisa melakukannya untuk Anda.",
    badToken: "Itu bukan token feedback: 16 atau lebih huruf, angka atau - _ . tanpa spasi, koma atau titik dua.",
    forbidden: "Dashboard ini tidak bisa mengubah pengaturan feedback. Buka di komputer yang menjalankan claude-manager.",
    failed: "Ada yang salah di komputer ini. Coba lagi; kalau tetap gagal, jalankan claude-manager doctor.",
    readerRefused: "Server tidak menerima token pembaca. Tempel yang baru di atas.",
  },
);

/** A Test answer in plain words, with what to do next. */
export function testText(which: TestWhich, r: Pick<TestResult, "code">): { tone: "success" | "danger" | "warning"; text: string } {
  const t = SAY();
  const texts: Record<string, string> = { ...t.test, ok: which === "url" ? t.urlOk : t.readerOk };
  return { tone: r.code === "ok" ? "success" : r.code === "rate-limited" || r.code === "no-token" ? "warning" : "danger", text: texts[r.code] ?? t.testUnfinished };
}

/** Why queued reports wait, in plain words. */
export const REASON_TEXT = words<Record<QueueReason, string>>(
  {
    paused: "The feedback server is not taking reports right now.",
    unauthorized: "The server turned this computer's request down.",
    "rate-limited": "The server asked this computer to slow down.",
    unreachable: "The feedback server can't be reached.",
    "bad-url": "The feedback server address can't be used.",
    "server-error": "The feedback server answered with an error.",
  },
  {
    paused: "Server feedback sedang tidak menerima laporan.",
    unauthorized: "Server menolak permintaan komputer ini.",
    "rate-limited": "Server meminta komputer ini melambat.",
    unreachable: "Server feedback tidak bisa dihubungi.",
    "bad-url": "Alamat server feedback tidak bisa dipakai.",
    "server-error": "Server feedback menjawab dengan error.",
  },
);

/** The fix for each reason, shown under it. */
export const REASON_FIX = words<Record<QueueReason, string>>(
  {
    paused: "Nothing to do: they are sent again automatically.",
    unauthorized: "An old server may need an update. Press Send now to try again.",
    "rate-limited": "Nothing to do: they are sent again automatically.",
    unreachable: "They are sent again automatically. Check the server address and the internet connection, then press Test.",
    "bad-url": "Correct the server address in Settings › Feedback: it must start with https:// (http:// only for this computer).",
    "server-error": "They are sent again automatically. Check the feedback server is running, or press Send now.",
  },
  {
    paused: "Anda tidak perlu melakukan apa-apa: laporan dikirim lagi otomatis.",
    unauthorized: "Server lama mungkin perlu update. Tekan Kirim sekarang untuk mencoba lagi.",
    "rate-limited": "Anda tidak perlu melakukan apa-apa: laporan dikirim lagi otomatis.",
    unreachable: "Laporan dikirim lagi otomatis. Periksa alamat server dan koneksi internet, lalu tekan Tes.",
    "bad-url": "Perbaiki alamat server di Settings › Feedback: harus diawali https:// (http:// hanya untuk komputer ini).",
    "server-error": "Laporan dikirim lagi otomatis. Pastikan server feedback berjalan, atau tekan Kirim sekarang.",
  },
);

/** "in 3m" / "now" for the next retry. */
export const nextRetryText = (nextAt: number | null, now: number): string | null =>
  nextAt === null ? null : nextAt <= now ? SAY().now : SAY().inTime(fmtDuration(nextAt - now));

/** The dashboard banner: only for a server address that can't be used (the one thing waiting can't fix itself). */
export function bannerOf(view: Pick<FeedbackView, "queue"> | undefined): { text: string; fix: string } | null {
  if (view?.queue.reason !== "bad-url") return null;
  return { text: REASON_TEXT()["bad-url"], fix: REASON_FIX()["bad-url"] };
}

/** A failed call as the owner should read it: what happened and what to do next, never the raw server text. */
export function failureText(err: unknown): string {
  const t = SAY();
  if (!(err instanceof ApiWriteError)) return t.unreached;
  if (err.code === "loopback-url") return t.loopback;
  if (err.code === "local-only") return t.localOnly;
  if (err.status === CONFLICT) return t.ownerOnly;
  if (err.status === BAD_REQUEST && err.path.includes("/token")) return t.badToken;
  if (err.status === FORBIDDEN) return t.forbidden;
  return t.failed;
}

/** A failed inbox action: the server's own words for "taken by X" and "not your project", plain text otherwise. */
export function inboxFailureText(err: unknown): string {
  if (err instanceof ApiWriteError && (err.status === CONFLICT || err.status === FORBIDDEN) && err.serverMessage) return err.serverMessage;
  if (err instanceof ApiWriteError && err.status === 401) return SAY().readerRefused;
  return failureText(err);
}
