import type { ManagersList } from "../../server/managers.types.ts";
import type { TelegramView } from "../../server/telegram.api.ts";
import type { BotInfo, TelegramSettings } from "../../telegram/telegram.types.ts";
import type { NodeLinkResult, TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { useEffect, useState } from "react";
import { ApiWriteError, getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { words } from "../../lang/lang.ts";
import { originOf } from "./need.origin.ts";
import { managerName } from "./plain.names.ts";

// Client of /api/telegram (src/server/telegram.api.ts) and the pure rules of the Settings › Telegram wizard: which step to
// show from the server's state (so a reload resumes where the owner left off), the checklist and the recovery texts.

export type { TelegramView };
export const TELEGRAM_API = "/api/telegram";
const ANY = "*";
export const BOTFATHER_URL = "https://t.me/BotFather";
export const TOKEN_CLI = "claude-manager secret set telegram-bot-token";
/** getUpdates long-polls for 50 s; a poll older than this means polling is not running. */
export const POLL_FRESH_MS = 2 * 60_000;

const FORBIDDEN = 403;

/** How the read reaches the server; tests pass their own. */
export interface ReadIo { fetch: (url: string, init: RequestInit) => Promise<Response>; token: () => Promise<string | null> }
const pageIo: ReadIo = { fetch: (url, init) => fetch(url, init), token: async () => (getSession() ?? (await loadSession())).token };

/** GET /api/telegram with the page token, which the server requires on this read (it holds the pairing link). */
export async function getTelegram(signal?: AbortSignal, io: ReadIo = pageIo): Promise<TelegramView> {
  const once = async () => {
    const token = await io.token();
    return io.fetch(TELEGRAM_API, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN && io === pageIo) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(`GET ${TELEGRAM_API} failed (${res.status}): ${typeof err.error === "string" ? err.error : res.statusText}`);
  }
  return (await res.json()) as TelegramView;
}

/** The Telegram view, re-read whenever `tick` changes. */
export function useTelegram(tick: number): { data: TelegramView | undefined; error: Error | undefined } {
  const [state, setState] = useState<{ data: TelegramView | undefined; error: Error | undefined }>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getTelegram(ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [tick]);
  return state;
}

export const putToken = (token: string) => sendJson<{ bot: BotInfo; leaked: boolean }>("PUT", `${TELEGRAM_API}/token`, { token }, ANY);
export const startPair = () => sendJson<TelegramStatus>("POST", `${TELEGRAM_API}/pair`, {}, ANY);
/** Confirms the candidate the owner saw (`userId`); the host refuses when another one has replaced it. */
export const confirmPair = (userId: number) => sendJson<TelegramStatus>("POST", `${TELEGRAM_API}/pair/confirm`, { userId }, ANY);
export const unpair = () => sendJson<TelegramStatus>("POST", `${TELEGRAM_API}/unpair`, {}, ANY);
export const sendTest = () => sendJson<{ messageId: number }>("POST", `${TELEGRAM_API}/test`, {}, ANY);
export const setAfk = (on: boolean) => sendJson<TelegramStatus>("POST", `${TELEGRAM_API}/afk`, { on }, ANY);
/** Lets a chat close idle apps, or not; the server takes it only from the page on this computer. */
export const setCloseApps = (on: boolean) => sendJson<TelegramStatus>("PUT", `${TELEGRAM_API}/close-apps`, { on }, ANY);
/** Gives the remotes (all when `nodes` is absent) the send-only link; per-remote results. */
export const linkRemotes = (nodes?: string[]) => sendJson<NodeLinkResult>("POST", `${TELEGRAM_API}/remotes/link`, nodes ? { nodes } : {}, ANY);
export const unlinkRemotes = (nodes?: string[]) => sendJson<NodeLinkResult>("POST", `${TELEGRAM_API}/remotes/unlink`, nodes ? { nodes } : {}, ANY);
export const putTelegramSetting =<K extends keyof TelegramSettings>(key: K, value: TelegramSettings[K]) =>
  sendJson<{ settings: TelegramSettings }>("PUT", `${TELEGRAM_API}/settings`, { key, value }, ANY);

/** 1 BotFather, 2 paste the token, 3 the bot Telegram confirmed, 4 the one-time link, 5 test message and checklist. */
export type WizardStep = 1 | 2 | 3 | 4 | 5;
export const STEP_TITLES = words<Record<WizardStep, string>>(
  { 1: "Create a bot", 2: "Paste its token", 3: "Check the bot", 4: "Connect your account", 5: "Send a test" },
  { 1: "Buat bot", 2: "Tempel token-nya", 3: "Periksa bot", 4: "Hubungkan akun Anda", 5: "Kirim tes" },
);

const SAY = words(
  {
    tokenAccepted: "Token accepted by Telegram", tokenRefused: "Telegram refused the token: paste a new one.", pasteToken: "Paste the bot token.",
    listening: "Listening for your messages", conflict: "Another program or computer uses this bot. Stop it, or create a separate bot for this computer.",
    waiting: "Waiting for the first check; make sure the claude-manager host is running.",
    account: "Your Telegram account connected", openLink: "Open the one-time link and confirm here.",
    delivered: "Test message delivered", pressTest: "Press Send test.",
    badToken: "That doesn't look like a bot token. Copy the whole line BotFather sent under \"Use this token to access the HTTP API\" (digits, a colon, then 35 characters).",
    localOnly: "Set up Telegram on the computer that runs claude-manager, or through your own ssh tunnel.",
    refused: (why: string) => `Telegram refused this token: it is wrong or was revoked. In BotFather send /mybots, pick your bot, then API Token to copy the current one. (${why})`,
    unreachable: (why: string) => `Couldn't reach Telegram. Check this computer's internet connection, or a firewall or VPN blocking api.telegram.org, then try again. (${why})`,
    hostStopped: "The claude-manager host isn't running. Start it from the Managers page, then try again.",
    notReady: (why: string) => `Not ready to send yet: ${why}`,
    listHostDown: "The claude-manager host isn't running, so the manager list can't be read. Start it from the Managers page to pick one.",
  },
  {
    tokenAccepted: "Token diterima Telegram", tokenRefused: "Telegram menolak token ini: tempel token baru.", pasteToken: "Tempel token bot.",
    listening: "Menunggu pesan Anda", conflict: "Program atau komputer lain memakai bot ini. Hentikan, atau buat bot terpisah untuk komputer ini.",
    waiting: "Menunggu pemeriksaan pertama; pastikan host claude-manager berjalan.",
    account: "Akun Telegram Anda terhubung", openLink: "Buka link sekali pakai dan konfirmasi di sini.",
    delivered: "Pesan tes terkirim", pressTest: "Tekan Kirim tes.",
    badToken: "Itu tidak seperti token bot. Salin seluruh baris yang dikirim BotFather di bawah \"Use this token to access the HTTP API\" (angka, titik dua, lalu 35 karakter).",
    localOnly: "Siapkan Telegram di komputer yang menjalankan claude-manager, atau lewat ssh tunnel Anda sendiri.",
    refused: (why: string) => `Telegram menolak token ini: salah atau sudah dicabut. Di BotFather kirim /mybots, pilih bot Anda, lalu API Token untuk menyalin token yang berlaku. (${why})`,
    unreachable: (why: string) => `Telegram tidak bisa dihubungi. Periksa koneksi internet komputer ini, atau firewall atau VPN yang memblokir api.telegram.org, lalu coba lagi. (${why})`,
    hostStopped: "Host claude-manager tidak berjalan. Jalankan dari halaman Managers, lalu coba lagi.",
    notReady: (why: string) => `Belum siap mengirim: ${why}`,
    listHostDown: "Host claude-manager tidak berjalan, jadi list manager tidak bisa dibaca. Jalankan dari halaman Managers untuk memilih.",
  },
);

/**
 * Where the wizard resumes from the server's state alone: no token → 1, a dead or unreadable one → 2, a valid token with no
 * pairing link yet → 3, a link or a candidate to confirm → 4, paired → 5 (with the settings).
 */
export function stepOf(s: TelegramStatus): WizardStep {
  if (s.tokenState === "missing") return 1;
  if (s.tokenState !== "ok" || !s.bot) return 2;
  if (s.owner) return 5;
  return s.pair ? 4 : 3;
}

/** What a paste looks like while it is typed: nothing yet, a bot token (already cleaned of spaces and quotes), or not one. */
export type TokenShape = { kind: "empty" } | { kind: "ok"; token: string; trimmed: boolean } | { kind: "bad" };
export function tokenShape(raw: string, clean: (raw: string) => string | null): TokenShape {
  if (!raw.trim()) return { kind: "empty" };
  const token = clean(raw);
  return token ? { kind: "ok", token, trimmed: token !== raw } : { kind: "bad" };
}

export interface CheckItem { id: "token" | "polling" | "owner" | "test"; label: string; ok: boolean; hint: string }

/** The four things the last step verifies, each with what to do when it is not done. */
export function checklist(s: TelegramStatus, now: number): CheckItem[] {
  const polled = s.lastPollAt !== null && now - Date.parse(s.lastPollAt) < POLL_FRESH_MS;
  const t = SAY();
  return [
    { id: "token", label: t.tokenAccepted, ok: s.tokenState === "ok", hint: s.tokenState === "dead" ? t.tokenRefused : t.pasteToken },
    { id: "polling", label: t.listening, ok: polled && !s.conflict, hint: s.conflict ? t.conflict : t.waiting },
    { id: "owner", label: t.account, ok: s.owner !== null, hint: t.openLink },
    { id: "test", label: t.delivered, ok: s.testAt !== null, hint: t.pressTest },
  ];
}

/** A failed write as the owner should read it: what happened and what to do next. */
export function recoveryText(err: unknown): string {
  if (!(err instanceof ApiWriteError)) return err instanceof Error ? err.message : String(err);
  const t = SAY();
  if (err.code === "token-format") return t.badToken;
  if (err.code === "local-only") return t.localOnly;
  if (err.path.endsWith("/token") && err.status === 400) return t.refused(err.serverMessage);
  if (err.status === 502) return t.unreachable(err.serverMessage);
  if (err.status === 503) return t.hostStopped;
  if (err.status === 409 && err.path.endsWith("/test")) return t.notReady(err.serverMessage);
  return err.serverMessage;
}

/** GET /api/managers: the list, or `{ hostDown: true }` while the host is stopped (hostDownOk turns its 503 into a 200). */
export type ManagersReply = ManagersList | { hostDown: true };
export const telegramHostDownText = (): string => SAY().listHostDown;

/** The managers "Messages go to" may name (job runs left out), or "host-down"; still loading reads as none. */
export function managerChoices(reply: ManagersReply | undefined): ManagersList["managers"] | "host-down" {
  if (!reply) return [];
  if ("hostDown" in reply && reply.hostDown) return "host-down";
  return Array.isArray((reply as ManagersList).managers) ? (reply as ManagersList).managers.filter((m) => !m.unattended) : [];
}

/** How "Messages go to" names manager `id`, job runs included; null until the list is read, words for one that is gone. */
export function targetName(reply: ManagersReply | undefined, id: string): string | null {
  if (!reply || !("managers" in reply)) return null;
  const m = reply.managers.find((x) => x.id === id);
  return m ? (m.name ?? originOf(m)) : managerName(id);
}

/** "@user (Name)" or just the name when the account has no username. */
export const who = (p: { name: string; username: string | null }): string => (p.username ? `@${p.username} (${p.name})` : p.name);
