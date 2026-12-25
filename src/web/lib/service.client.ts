import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";
import { words } from "../../lang/lang.ts";

/** Answer of every `/api/service` call. */
export interface ServiceStatus {
  supported: boolean; platform: string; installed: boolean; running: boolean;
  pid?: number; logPath: string; unitPath?: string; tccBlocked?: boolean; message?: string;
}
export type ServiceAction = "install" | "uninstall" | "restart";

export const SERVICE_PATH = "/api/service";
export const POLL_EVERY_MS = 2000;
export const POLL_FOR_MS = 30_000;
const ANY = "*";

/** Every word of the Background service card. */
export const SERVICE_SAY = words(
  {
    title: "Run in the background", subtitle: "Keep the dashboard running after you close the terminal and start it when you log in.",
    tcc: "macOS is blocking access to your Documents folder. Open System Settings → Privacy & Security → Full Disk Access and add claude-manager.",
    stopBody: "Stop running in the background? The dashboard stops when you close this page's server.", stopTitle: "Stop running in the background?",
    restarting: "Restarting…", readOnlyChip: "Read-only: can't change this", loading: "Loading…", process: "Process", logFile: "Log file",
    copyAria: (path: string) => `Copy log path ${path}`, copy: "Copy path", copied: "Copied",
    install: "Run in the background", restart: "Restart", uninstall: "Stop running in the background",
    unsupported: (platform: string) => `Not available on ${platform} yet.`, notRunning: "Not running in the background.",
    stopped: "Installed, but not running.", running: "Running",
    late: (action: string) => `${action} did not finish in 30 seconds. Check the log file, then try again.`,
    readOnlyFix: "The dashboard is read-only. Start it with write access, then try again.", logFix: "Check the log file, then try again.",
    failInstall: "Couldn't set up background running", failUninstall: "Couldn't stop running in the background",
    failRestart: "Couldn't restart", failLoad: "Couldn't read the background status",
  },
  {
    title: "Jalankan di latar belakang", subtitle: "Dashboard tetap berjalan setelah terminal ditutup, dan menyala saat Anda login.",
    tcc: "macOS menghalangi akses ke folder Documents Anda. Buka System Settings → Privacy & Security → Full Disk Access lalu tambahkan claude-manager.",
    stopBody: "Berhenti berjalan di latar belakang? Dashboard berhenti saat server halaman ini Anda tutup.", stopTitle: "Berhenti berjalan di latar belakang?",
    restarting: "Memulai ulang…", readOnlyChip: "Hanya baca: tidak bisa diubah", loading: "Memuat…", process: "Proses", logFile: "File log",
    copyAria: (path: string) => `Salin lokasi log ${path}`, copy: "Salin lokasi", copied: "Tersalin",
    install: "Jalankan di latar belakang", restart: "Mulai ulang", uninstall: "Berhenti berjalan di latar belakang",
    unsupported: (platform: string) => `Belum tersedia di ${platform}.`, notRunning: "Tidak berjalan di latar belakang.",
    stopped: "Terpasang, tetapi tidak berjalan.", running: "Berjalan",
    late: (action: string) => `${action} belum selesai dalam 30 detik. Periksa file log, lalu coba lagi.`,
    readOnlyFix: "Dashboard ini hanya baca. Jalankan dengan akses tulis, lalu coba lagi.", logFix: "Periksa file log, lalu coba lagi.",
    failInstall: "Tidak bisa menyiapkan jalan di latar belakang", failUninstall: "Tidak bisa menghentikan jalan di latar belakang",
    failRestart: "Tidak bisa memulai ulang", failLoad: "Tidak bisa membaca status latar belakang",
  },
);
export const TCC_NOTICE = SERVICE_SAY("en").tcc;
export const STOP_CONFIRM = SERVICE_SAY("en").stopBody;

export const getService = () => getJson<ServiceStatus>(SERVICE_PATH);
export const runService = (action: ServiceAction) => sendJson<ServiceStatus>("POST", `${SERVICE_PATH}/${action}`, {}, ANY);

/** What the card shows for a status: status line, tone, and the buttons in order. */
export interface ServiceView {
  text: string; tone: ToneKey; buttons: ("install" | "restart" | "uninstall")[];
  details: boolean; notice: string | null;
}

/** Maps a status (and read-only mode) to copy and buttons; the card only renders this. */
export function serviceView(s: ServiceStatus, readOnly: boolean): ServiceView {
  const t = SERVICE_SAY();
  const notice = s.tccBlocked ? [t.tcc, s.message].filter(Boolean).join(" ") : null;
  if (!s.supported) return { text: t.unsupported(s.platform), tone: "neutral", buttons: [], details: false, notice };
  const pick = <T,>(b: T[]) => (readOnly ? [] : b);
  if (!s.installed) return { text: t.notRunning, tone: "neutral", buttons: pick(["install" as const]), details: false, notice };
  if (!s.running) return { text: t.stopped, tone: "warning", buttons: pick(["restart" as const]), details: true, notice };
  return { text: t.running, tone: "success", buttons: pick(["restart" as const, "uninstall" as const]), details: true, notice };
}

/** Failed call as "<what>. <why>. <fix>." (docs/ux.md). 403 means the server is read-only. */
export function serviceError(action: ServiceAction | "load", err: unknown): string {
  const why = err instanceof Error ? (("serverMessage" in err ? String(err.serverMessage) : err.message)) : String(err);
  const status = (err as { status?: number }).status;
  const t = SERVICE_SAY();
  const fix = status === 403 ? t.readOnlyFix : t.logFix;
  const what = { install: t.failInstall, uninstall: t.failUninstall, restart: t.failRestart, load: t.failLoad }[action];
  return `${what}. ${why.replace(/[.\s]+$/, "")}. ${fix}`;
}

export interface PollDeps { get: () => Promise<ServiceStatus>; sleep: (ms: number) => Promise<void>; now: () => number }
const REAL: PollDeps = { get: getService, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now };

/**
 * After a restart/install/uninstall the server may be briefly down: poll until `done` holds or 30 s pass.
 * Fetch errors while the server is away are expected and keep polling; returns the last status seen, or null if none arrived.
 */
export async function pollService(done: (s: ServiceStatus) => boolean, d: PollDeps = REAL): Promise<ServiceStatus | null> {
  const end = d.now() + POLL_FOR_MS;
  let last: ServiceStatus | null = null;
  while (d.now() < end) {
    await d.sleep(POLL_EVERY_MS);
    try { last = await d.get(); if (done(last)) return last; } catch { /* server restarting: try again until the deadline */ }
  }
  return last;
}

/** What each action must reach before polling stops. */
export const settled: Record<ServiceAction, (s: ServiceStatus) => boolean> = {
  install: (s) => s.installed && s.running, uninstall: (s) => !s.installed, restart: (s) => s.running,
};
