import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";

/** Answer of every `/api/service` call. `since` is an optional ISO start time. */
export interface ServiceStatus {
  supported: boolean; platform: string; installed: boolean; running: boolean;
  pid?: number; logPath: string; unitPath?: string; tccBlocked?: boolean; message?: string; since?: string;
}
export type ServiceAction = "install" | "uninstall" | "restart";

export const SERVICE_PATH = "/api/service";
export const POLL_EVERY_MS = 2000;
export const POLL_FOR_MS = 30_000;
const ANY = "*";

export const TCC_NOTICE = "macOS is blocking access to your Documents folder. Open System Settings → Privacy & Security → Full Disk Access and add claude-manager.";
export const STOP_CONFIRM = "Stop running in the background? The dashboard stops when you close this page's server.";
export const RESTARTING = "Restarting…";
export const READ_ONLY_CHIP = "Read-only: can't change this";

export const getService = () => getJson<ServiceStatus>(SERVICE_PATH);
export const runService = (action: ServiceAction) => sendJson<ServiceStatus>("POST", `${SERVICE_PATH}/${action}`, {}, ANY);

/** What the card shows for a status: status line, tone, and the buttons in order. */
export interface ServiceView {
  text: string; tone: ToneKey; buttons: ("install" | "restart" | "uninstall")[];
  details: boolean; notice: string | null;
}

/** Maps a status (and read-only mode) to copy and buttons; the card only renders this. */
export function serviceView(s: ServiceStatus, readOnly: boolean): ServiceView {
  const notice = s.tccBlocked ? [TCC_NOTICE, s.message].filter(Boolean).join(" ") : null;
  if (!s.supported) return { text: `Not available on ${s.platform} yet.`, tone: "neutral", buttons: [], details: false, notice };
  const pick = <T,>(b: T[]) => (readOnly ? [] : b);
  if (!s.installed) return { text: "Not running in the background.", tone: "neutral", buttons: pick(["install" as const]), details: false, notice };
  if (!s.running) return { text: "Installed, but not running.", tone: "warning", buttons: pick(["restart" as const]), details: true, notice };
  return { text: s.since ? `Running · since ${new Date(s.since).toLocaleString()}` : "Running", tone: "success", buttons: pick(["restart" as const, "uninstall" as const]), details: true, notice };
}

/** Button label per action; the stop button keeps the plain-language wording from the spec. */
export const ACTION_LABEL: Record<"install" | "restart" | "uninstall", string> = {
  install: "Run in the background", restart: "Restart", uninstall: "Stop running in the background",
};

/** Failed call as "<what>. <why>. <fix>." (docs/ux.md). 403 means the server is read-only. */
export function serviceError(action: ServiceAction | "load", err: unknown): string {
  const why = err instanceof Error ? (("serverMessage" in err ? String(err.serverMessage) : err.message)) : String(err);
  const status = (err as { status?: number }).status;
  const fix = status === 403 ? "The dashboard is read-only. Start it with write access, then try again." : "Check the log file, then try again.";
  const what = { install: "Couldn't set up background running", uninstall: "Couldn't stop running in the background", restart: "Couldn't restart", load: "Couldn't read the background status" }[action];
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
