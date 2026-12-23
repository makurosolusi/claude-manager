import type { ArrivalKind, ReviewArrival } from "../peers/peers.thread.ts";
import { resolveSound } from "../sounds/sounds.catalog.ts";
import { soundFor, soundSettingsOf } from "../sounds/sounds.config.ts";
import { playerArgv, SOUND_FILE_ENV } from "../sounds/sounds.play.ts";
import { createBurst, ringFor, SOFT_VOLUME, tellsMore, type Burst, type Ring, type RingEvent } from "../sounds/sounds.ring.ts";
import type { HostEvent } from "./host.event.types.ts";

// What a friend's message sets off on the host: one that needs the owner rings, one that was handled or only read rings softly. The host wiring reads sleep mode, quiet hours and the sound setting.

export interface ArrivalNotice {
  /** Send the Telegram notice (the notifier holds it for the digest during quiet hours and sleep mode). */
  telegram: boolean;
  /** It may ring now (ringFor says how). */
  sound: boolean;
}

/** Why the owner is told of this message; undefined: not at all, or not yet (the reply desk has yet to say). */
const arrivalKind = (a: Pick<ReviewArrival, "state" | "kind">): ArrivalKind | undefined => a.kind ?? (a.state === "waiting" ? "request" : undefined);

/**
 * Telegram hears only of a message that needs the owner (a request, an answer, no automatic reply). A muted one (contact or thread) sets
 * off nothing. The sound also stays off while the owner sleeps, during quiet hours and when its event has none. `asleep` and `soundOn`
 * are read only when they decide something.
 */
export function arrivalNotice(a: Pick<ReviewArrival, "state" | "muted" | "kind">, o: { asleep: () => boolean; soundOn: (event: RingEvent) => boolean; quiet?: () => boolean }): ArrivalNotice {
  const kind = arrivalKind(a);
  if (!kind || a.muted) return { telegram: false, sound: false };
  return { telegram: kind !== "handled" && kind !== "read", sound: !o.asleep() && !o.quiet?.() && o.soundOn(ringFor(kind).event) };
}

/** The dashboard's default port (server/dashboard.api.ts); the host is not told of a `--port` override. */
export const DASHBOARD_PORT = 5757;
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

/** Plays the ring's sound on this computer and waits for the player: its exit code is the only sign that it failed. Never throws. */
export async function playRing(config: Record<string, unknown>, ring: Ring, d: PlayDeps = {}): Promise<Result> {
  try {
    const { events, volume } = soundSettingsOf(config);
    const id = soundFor(events, ring.event);
    if (!id) return { ok: false, error: `no ${ring.event} sound is set` };
    const file = d.resolve ? d.resolve(id) : resolveSound(id, { platform: d.platform });
    if (!file) return { ok: false, error: `sound "${id}" is not available` };
    const argv = playerArgv(file, ring.soft ? volume * SOFT_VOLUME : volume, { platform: d.platform });
    if (!argv) return { ok: false, error: "no sound player found on this machine" };
    const proc = (d.spawn ?? Bun.spawn)(argv, { env: { ...process.env, [SOUND_FILE_ENV]: file }, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    const code = await proc.exited;
    return code === 0 ? { ok: true } : { ok: false, error: `${argv[0]} exited with code ${code}` };
  } catch (err) {
    return { ok: false, error: `the sound player failed to start: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** The dashboard's frame. `kind` came later: a page without it reads every frame as a message that waits. */
export type PeerMessageFrame = Extract<HostEvent, { type: "peerMessage" }> & { kind: ArrivalKind };
const OS_TITLE: Record<Exclude<ArrivalKind, "handled">, string> = { request: "needs your yes or no", answer: "is an answer", unanswered: "got no automatic reply", read: "was read and gets no answer" };

export interface ArrivalDeps {
  asleep: () => boolean;
  quiet: () => boolean;
  /** Whether the event has a sound. */
  soundOn: (event: RingEvent) => boolean;
  /** Shared with the other notices on this computer, so together they ring once per burst; absent = one of its own. */
  burst?: Burst;
  tabVisible: () => boolean;
  /** The dashboard's port: a tab at this port on a loopback name is on this computer. */
  port: number;
  emit: (e: HostEvent) => void;
  telegram: (a: ReviewArrival) => void;
  play: (ring: Ring) => Promise<Result>;
  osNotify: (title: string) => Promise<Result>;
  log: (line: string) => void;
  now?: () => number;
}

/**
 * The listener for friends' messages: every open dashboard page gets a `peerMessage`, Telegram its notice, and, at most once per burst,
 * this computer plays the sound and (with no tab on screen) shows an OS notice; a request comes through after a softer one. One the desk
 * handled shows no OS notice. A message id acts once, and once more when there is more to tell (tellsMore).
 */
export function arrivalNotices(d: ArrivalDeps): (a: ReviewArrival) => void {
  const seen = new Map<string, ArrivalKind>();
  const told = new Set<string>();
  const now = d.now ?? Date.now;
  const sounds = d.burst ?? createBurst(), notices = createBurst();
  const report = (what: string, r: Promise<Result>, done?: string) =>
    void r.then((v) => {
      if (v.ok) return void (done && d.log(done));
      const line = `peers: ${what}: ${v.error}`;
      if (!told.has(line)) told.add(line), d.log(line);
    }, (err: unknown) => d.log(`peers: ${what}: ${err instanceof Error ? err.message : String(err)}`));
  return (a) => {
    const n = arrivalNotice(a, { asleep: d.asleep, quiet: d.quiet, soundOn: d.soundOn });
    const id = `${a.fromDevice}:${a.msgId}`, kind = arrivalKind(a);
    if (!kind || a.muted || (seen.has(id) && !tellsMore(seen.get(id), kind))) return;
    seen.set(id, kind);
    while (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
    if (n.telegram) d.telegram(a);
    const at = now(), from = noticeText(a.from, WHO_MAX);
    const frame: PeerMessageFrame = { type: "peerMessage", id, threadId: a.threadId, from, preview: noticeText(a.text, PREVIEW_MAX), at, sound: n.sound, port: d.port, kind };
    d.emit(frame);
    const ring = ringFor(kind);
    if (n.sound && sounds.take(ring.event, at)) report(`the ${ring.event} sound did not play`, d.play(ring), `peers: message ${id}: the sound played on this computer`);
    if (kind === "handled" || d.asleep() || d.quiet() || d.tabVisible() || !notices.take(ring.event, at)) return;
    report("the OS notice for a message did not show", d.osNotify(`${OS_TITLE[kind]}, from ${from}`));
  };
}
