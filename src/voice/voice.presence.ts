import type { VoiceSettings } from "./voice.config.ts";
import type { VoiceRoute } from "./voice.types.ts";

// Where an update is spoken, from facts about the owner. `probePresence` only reads (ioreg, pmset); `route` is pure.

export interface PresenceFacts {
  /** Time since the last keyboard or mouse input at this Mac; null = not known. */
  hidIdleMs: number | null;
  /** The screen is locked; null = not known. */
  locked: boolean | null;
  /** Another app keeps the display awake (a video, a call). */
  mediaAwake: boolean;
  /** Last input seen in a dashboard tab (epoch ms), or null. */
  webSeenAt: number | null;
  /** Last owner message on Telegram (epoch ms), or null. */
  telegramAt: number | null;
  /** Last report of a dashboard tab that is visible and can play sound (epoch ms), or null. */
  browserAt: number | null;
}

export interface RouteEnv {
  now: number;
  /** Quiet hours or sleep mode. */
  quiet: boolean;
  /** Telegram can send a voice note now. */
  telegram: boolean;
  /** A player exists on this machine. */
  canPlay: boolean;
}

/** An owner message on Telegram this recent means he is reading there. */
export const TELEGRAM_ACTIVE_MS = 2 * 60_000;
/** A dashboard tab counts as able to play sound when it reported in this recently. */
export const BROWSER_READY_MS = 2 * 60_000;
const MS_PER_MIN = 60_000;

/** "text" while the owner is around or it is quiet; else "browser" (a tab ready for sound), "computer" (this Mac idle and unlocked), "telegram", in that order, as `where` allows; "telegram" only when `voice.telegram` is on. */
export function route(f: PresenceFacts, s: Pick<VoiceSettings, "where" | "awayMin" | "whenPresent" | "telegram">, env: RouteEnv): VoiceRoute {
  const awayMs = s.awayMin * MS_PER_MIN;
  if (env.quiet) return "text";
  const atScreen = (f.webSeenAt !== null && env.now - f.webSeenAt < awayMs) || (f.hidIdleMs !== null && f.hidIdleMs < awayMs) || f.mediaAwake;
  // `whenPresent`: speak at the screen too, but only in the room (a tab or this Mac), never as a Telegram voice note.
  if (atScreen && !s.whenPresent) return "text";
  if (f.telegramAt !== null && env.now - f.telegramAt < TELEGRAM_ACTIVE_MS) return "text";
  const tab = f.browserAt !== null && env.now - f.browserAt < BROWSER_READY_MS;
  if ((s.where === "auto" || s.where === "browser") && tab) return "browser";
  if (s.where === "browser") return "text";
  if (s.where !== "telegram" && env.canPlay && f.locked === false && f.hidIdleMs !== null) return "computer";
  if (s.where !== "computer" && s.telegram && env.telegram && !atScreen) return "telegram";
  return "text";
}

export interface ProbeRun {
  (argv: string[]): Promise<{ code: number | null; stdout: string }>;
}
export interface ProbeOptions {
  platform?: NodeJS.Platform;
  run?: ProbeRun;
}

const PROBE_TIMEOUT_MS = 2000;
const NS_PER_MS = 1e6;
/** Programs whose display-sleep assertion is ours or a timer, not the owner watching something. */
const NOT_MEDIA_RE = /\((?:caffeinate|claude-manager|claude|bun)[^)]*\)/i;

const defaultRun: ProbeRun = async (argv) => {
  const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL" });
  const stdout = await new Response(child.stdout).text();
  return { code: await child.exited, stdout };
};

/** Idle milliseconds from `ioreg -c IOHIDSystem` output, or null. */
export function parseHidIdle(out: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(out);
  return m ? Math.floor(Number(m[1]) / NS_PER_MS) : null;
}

/** True when the session plist lists `CGSSessionScreenIsLocked` as true. The key is absent while unlocked. */
export const parseLocked = (out: string): boolean => /<key>CGSSessionScreenIsLocked<\/key>\s*<true\s*\/>/.test(out);

/** True when a process other than ours holds a "keep the display awake" assertion (`pmset -g assertions`). */
export function parseMediaAwake(out: string): boolean {
  return out.split("\n").some((l) => /\bpid \d+\(/.test(l) && l.includes("PreventUserIdleDisplaySleep") && !NOT_MEDIA_RE.test(l));
}

/** The machine-side facts. Off macOS or on any probe failure the fact is unknown (null / false), which `route` treats as "do not play here". */
export async function probePresence(o: ProbeOptions = {}): Promise<Pick<PresenceFacts, "hidIdleMs" | "locked" | "mediaAwake">> {
  const none = { hidIdleMs: null, locked: null, mediaAwake: false };
  if ((o.platform ?? process.platform) !== "darwin") return none;
  const run = o.run ?? defaultRun;
  const ok = async (argv: string[]): Promise<string | null> => {
    try {
      const r = await run(argv);
      return r.code === 0 ? r.stdout : null;
    } catch {
      return null; // a probe that cannot run leaves its fact unknown
    }
  };
  const [hid, session, power] = await Promise.all([ok(["ioreg", "-c", "IOHIDSystem", "-d", "4"]), ok(["ioreg", "-n", "Root", "-d1", "-a"]), ok(["pmset", "-g", "assertions"])]);
  return { hidIdleMs: hid === null ? null : parseHidIdle(hid), locked: session === null ? null : parseLocked(session), mediaAwake: power === null ? false : parseMediaAwake(power) };
}
