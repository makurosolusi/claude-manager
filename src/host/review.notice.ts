import type { ReviewArrival } from "../peers/peers.thread.ts";
import { resolveSound } from "../sounds/sounds.catalog.ts";
import { soundFor, soundSettingsOf } from "../sounds/sounds.config.ts";
import { playerArgv, SOUND_FILE_ENV } from "../sounds/sounds.play.ts";
import type { HostEvent } from "./host.event.types.ts";

// What a friend's message arriving for review sets off on the host. The host wiring reads sleep mode, quiet hours and the sound setting.

export interface ArrivalNotice {
  /** Send the Telegram notice (the notifier holds it for the digest during quiet hours and sleep mode). */
  telegram: boolean;
  /** Play the "message" sound now. */
  sound: boolean;
}

/**
 * Only a message that waits for the owner and is not muted (contact or thread) notifies. The sound also stays off while the owner
 * sleeps, during quiet hours and when no message sound is set. `asleep` and `soundOn` are read only when they decide something.
 */
export function arrivalNotice(a: Pick<ReviewArrival, "state" | "muted">, o: { asleep: () => boolean; soundOn: () => boolean; quiet?: () => boolean }): ArrivalNotice {
  if (a.state !== "waiting" || a.muted) return { telegram: false, sound: false };
  return { telegram: true, sound: !o.asleep() && !o.quiet?.() && o.soundOn() };
}

/** The dashboard's default port (server/dashboard.api.ts); the host is not told of a `--port` override. */
export const DASHBOARD_PORT = 5757;
/** Messages arriving this close together make one sound and one OS notice. */
export const BURST_MS = 10_000;
export const PREVIEW_MAX = 100;
const WHO_MAX = 140;
const SEEN_MAX = 500;
/** A tab that said it is visible this recently still is (it says so every 60 s). */
const TAB_VISIBLE_MS = 75_000;

/** A friend's text as one plain line: control and direction characters out, spaces collapsed, cut to `max`. */
export const noticeText = (s: string, max: number): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Whether a dashboard tab is on screen, from the tabs' own `voice.seen` pings; `verb` wraps that verb to hear them. */
export function tabVisibility(now: () => number = Date.now) {
  let at = -Infinity;
  const seen = (visible: unknown): void => {
    if (typeof visible === "boolean") at = visible ? now() : -Infinity;
  };
  return {
    seen,
    visible: (): boolean => now() - at < TAB_VISIBLE_MS,
    verb<A extends { visible?: boolean }, R>(handlers: { "voice.seen"?: (a: A) => R } | undefined): { "voice.seen"?: (a: A) => R } {
      const inner = handlers?.["voice.seen"];
      return inner ? { "voice.seen": (a) => (seen(a?.visible), inner(a)) } : {};
    },
  };
}

type Result = { ok: true } | { ok: false; error: string };

export interface PlayDeps {
  platform?: NodeJS.Platform;
  resolve?: (id: string) => string | null;
  spawn?: (cmd: string[], opts: Record<string, unknown>) => { exited: Promise<number> };
}

/** Plays the "message" sound on this computer and waits for the player: its exit code is the only sign that it failed. Never throws. */
export async function playMessageSound(config: Record<string, unknown>, d: PlayDeps = {}): Promise<Result> {
  try {
    const { events, volume } = soundSettingsOf(config);
    const id = soundFor(events, "message");
    if (!id) return { ok: false, error: "no message sound is set" };
    const file = d.resolve ? d.resolve(id) : resolveSound(id, { platform: d.platform });
    if (!file) return { ok: false, error: `sound "${id}" is not available` };
    const argv = playerArgv(file, volume, { platform: d.platform });
    if (!argv) return { ok: false, error: "no sound player found on this machine" };
    const proc = (d.spawn ?? Bun.spawn)(argv, { env: { ...process.env, [SOUND_FILE_ENV]: file }, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    const code = await proc.exited;
    return code === 0 ? { ok: true } : { ok: false, error: `${argv[0]} exited with code ${code}` };
  } catch (err) {
    return { ok: false, error: `the sound player failed to start: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export interface ArrivalDeps {
  asleep: () => boolean;
  quiet: () => boolean;
  soundOn: () => boolean;
  tabVisible: () => boolean;
  /** The dashboard's port: a tab at this port on a loopback name is on this computer. */
  port: number;
  emit: (e: HostEvent) => void;
  telegram: (a: ReviewArrival) => void;
  play: () => Promise<Result>;
  osNotify: (title: string) => Promise<Result>;
  log: (line: string) => void;
  now?: () => number;
}

/**
 * The listener for a friend's message that waits for review: every open dashboard page gets one `peerMessage`, Telegram its notice,
 * and, at most once per burst, this computer plays the sound and (with no tab on screen) shows an OS notice. A message id acts once.
 */
export function arrivalNotices(d: ArrivalDeps): (a: ReviewArrival) => void {
  const seen = new Set<string>();
  const told = new Set<string>();
  const now = d.now ?? Date.now;
  let loudAt = -Infinity;
  const report = (what: string, r: Promise<Result>, done?: string) =>
    void r.then((v) => {
      if (v.ok) return void (done && d.log(done));
      const line = `peers: ${what}: ${v.error}`;
      if (!told.has(line)) told.add(line), d.log(line);
    }, (err: unknown) => d.log(`peers: ${what}: ${err instanceof Error ? err.message : String(err)}`));
  return (a) => {
    const n = arrivalNotice(a, { asleep: d.asleep, quiet: d.quiet, soundOn: d.soundOn });
    const id = `${a.fromDevice}:${a.msgId}`;
    if (!n.telegram || seen.has(id)) return;
    seen.add(id);
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value!);
    d.telegram(a);
    const at = now(), from = noticeText(a.from, WHO_MAX);
    d.emit({ type: "peerMessage", id, threadId: a.threadId, from, preview: noticeText(a.text, PREVIEW_MAX), at, sound: n.sound, port: d.port });
    if (d.asleep() || d.quiet() || at - loudAt < BURST_MS) return;
    loudAt = at;
    if (n.sound) report("the message sound did not play", d.play(), `peers: message ${id}: the sound played on this computer`);
    if (!d.tabVisible()) report("the OS notice for a message did not show", d.osNotify(`waits for your review, from ${from}`));
  };
}
