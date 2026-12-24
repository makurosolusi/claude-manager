// T-1169: what makes the video lag on the owner's own connection. The dashboard tab keeps a few numbers per window of
// a connected stream and posts the bad windows and a summary (server/video.stats.ts writes them down). Numbers and a
// few fixed words only. The server reads this file too, so it imports nothing.

export const STATS_PATH = "/api/browser/video/stats";
export const WINDOW_MS = 5_000;
export const POST_GAP_MS = 30_000;
export const SUMMARY_MS = 5 * 60_000;
/** One post holds at most this many bad windows, each with the window just before it. */
export const BAD_PER_POST = 6;
const GAP_BAD_MS = 400;
const CONCEALED_BAD_PCT = 3;
/** A swipe or a resume still shows in the numbers this long after the page reported it. */
const SETTLE_MS = 2_000;
const BIG = 1e9;

/** The numbers kept per block, each with its highest believable value. */
const FIELDS = {
  video: { decoded: BIG, freezes: BIG, freezeMs: BIG, dropped: BIG, lost: BIG, nack: BIG, pli: BIG, jitterMs: 60_000, bufferMs: 60_000, w: 10_000, h: 10_000, kbps: 1e6 },
  // silentPct is the part of concealedPct that was made up as silence; only the rest can be heard as a pop.
  audio: { concealedPct: 100, silentPct: 100, lost: BIG, bufferMs: 60_000 },
  net: { rttMs: 60_000 },
  tab: { gapMs: BIG, lateMs: BIG },
  sender: { kbps: 1e6, encoded: BIG, sent: BIG, encodeMs: 60_000, w: 10_000, h: 10_000, lateMs: BIG, soundPct: 200 },
} as const;
type Block = keyof typeof FIELDS;
export type Numbers<B extends Block> = Partial<Record<keyof (typeof FIELDS)[B], number>>;

const STATES = ["ok", "bad", "changed", "idle", "hidden"] as const;
const PATHS = ["host", "srflx", "relay"] as const;
const REASONS = ["none", "cpu", "bandwidth", "other"] as const;
const COUNTS = ["windows", "bad", "changed", "idle", "hidden", "rough"] as const;

export interface Sender extends Numbers<"sender"> { reason?: (typeof REASONS)[number] }
export interface StatsWindow {
  t: number;
  state: (typeof STATES)[number];
  video: Numbers<"video">;
  audio: Numbers<"audio">;
  net: Numbers<"net"> & { path?: (typeof PATHS)[number] };
  tab: Numbers<"tab"> & { hidden: boolean };
  sender?: Sender;
}
/** `rough`: marked windows (changed, idle, hidden) that would otherwise have been bad. */
export type Summary = Record<(typeof COUNTS)[number], number> & { [B in Block]?: Numbers<B> };
export interface StatsBody { windows?: StatsWindow[]; summary?: Summary }

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const word = <T extends string>(list: readonly T[], v: unknown): T | undefined => list.find((w) => w === v);

function numbers<B extends Block>(block: B, value: unknown): Numbers<B> {
  const from = record(value);
  return Object.fromEntries(Object.entries<number>(FIELDS[block]).flatMap(([name, max]) => {
    const v = from[name];
    return finite(v) ? [[name, Math.min(Math.max(Math.round(v * 10) / 10, 0), max)]] : [];
  })) as Numbers<B>;
}

/** The page's own numbers, as far as they can be trusted. */
export function cleanSender(value: unknown): Sender {
  const reason = word(REASONS, record(value).reason);
  return { ...numbers("sender", value), ...(reason && { reason }) };
}

function cleanWindow(value: unknown): StatsWindow | null {
  const w = record(value);
  const state = word(STATES, w.state);
  if (!state || !finite(w.t) || w.t < 0 || w.t > 1e14) return null;
  const path = word(PATHS, record(w.net).path);
  return {
    t: Math.round(w.t), state, video: numbers("video", w.video), audio: numbers("audio", w.audio),
    net: { ...numbers("net", w.net), ...(path && { path }) },
    tab: { ...numbers("tab", w.tab), hidden: record(w.tab).hidden === true },
    ...(w.sender !== undefined && { sender: cleanSender(w.sender) }),
  };
}

/** A post's body with only known, bounded fields; null when nothing in it is usable. */
export function cleanBody(value: unknown): StatsBody | null {
  const b = record(value);
  const windows = Array.isArray(b.windows) ? b.windows.slice(0, 2 * BAD_PER_POST).flatMap((w) => cleanWindow(w) ?? []) : [];
  const s = record(b.summary);
  const summary = COUNTS.every((c) => finite(s[c]))
    ? ({
        ...Object.fromEntries(COUNTS.map((c) => [c, Math.min(Math.max(Math.round(s[c] as number), 0), BIG)])),
        ...Object.fromEntries((Object.keys(FIELDS) as Block[]).map((block) => [block, numbers(block, s[block])])),
      } as Summary)
    : null;
  if (!windows.length && !summary) return null;
  return { ...(windows.length && { windows }), ...(summary && { summary }) };
}

// The receiver's side.

type Entry = Record<string, unknown>;
/** The parts of an RTCStatsReport that are read; the counters are totals since the connection began. */
export interface Totals { at: number; video: Entry; audio: Entry; pair: Entry; path?: (typeof PATHS)[number] }

export function readTotals(report: { forEach(each: (s: Entry) => void): void }, at: number): Totals {
  const byId = new Map<unknown, Entry>();
  let video: Entry = {}, audio: Entry = {}, chosen: unknown, selected: Entry | undefined;
  report.forEach((s) => {
    byId.set(s.id, s);
    if (s.type === "inbound-rtp") s.kind === "video" ? (video = s) : (audio = s);
    if (s.type === "transport") chosen = s.selectedCandidatePairId;
    if (s.type === "candidate-pair" && (s.selected === true || (s.nominated === true && s.state === "succeeded"))) selected = s;
  });
  const pair = byId.get(chosen) ?? selected ?? {};
  // Only the kind of the two ends: their addresses are never read.
  const kinds = [pair.localCandidateId, pair.remoteCandidateId].map((id) => byId.get(id)?.candidateType);
  const path = kinds.includes("relay") ? "relay" : kinds.includes("srflx") || kinds.includes("prflx") ? "srflx" : kinds.includes("host") ? "host" : undefined;
  return { at, video, audio, pair, path };
}

const num = (v: unknown): number => (finite(v) ? v : 0);
const grown = (a: Entry, b: Entry, name: string) => Math.max(num(b[name]) - num(a[name]), 0);
const per = (total: number, count: number) => (count > 0 ? total / count : 0);
const bufferMs = (a: Entry, b: Entry) => per(grown(a, b, "jitterBufferDelay"), grown(a, b, "jitterBufferEmittedCount")) * 1000;

export interface Tab { gapMs: number; lateMs: number; hidden: boolean; changed: boolean; idle: boolean }

/** What happened between two readings, and whether the owner would have seen or heard it as a lag. */
export function diffWindow(prev: Totals, next: Totals, tab: Tab, sender: Sender | null): { window: StatsWindow; rough: boolean } {
  const [v0, v1, a0, a1] = [prev.video, next.video, prev.audio, next.audio];
  const window = cleanWindow({
    t: next.at,
    state: "ok",
    video: {
      decoded: grown(v0, v1, "framesDecoded"), freezes: grown(v0, v1, "freezeCount"), freezeMs: grown(v0, v1, "totalFreezesDuration") * 1000,
      dropped: grown(v0, v1, "framesDropped"), lost: grown(v0, v1, "packetsLost"), nack: grown(v0, v1, "nackCount"), pli: grown(v0, v1, "pliCount"),
      jitterMs: num(v1.jitter) * 1000, bufferMs: bufferMs(v0, v1), w: num(v1.frameWidth), h: num(v1.frameHeight),
      kbps: per(grown(v0, v1, "bytesReceived") * 8, next.at - prev.at),
    },
    audio: {
      concealedPct: per(grown(a0, a1, "concealedSamples") * 100, grown(a0, a1, "totalSamplesReceived")),
      silentPct: per(grown(a0, a1, "silentConcealedSamples") * 100, grown(a0, a1, "totalSamplesReceived")),
      lost: grown(a0, a1, "packetsLost"), bufferMs: bufferMs(a0, a1),
    },
    net: { rttMs: num(next.pair.currentRoundTripTime) * 1000, path: next.path },
    tab: { gapMs: tab.gapMs, lateMs: tab.lateMs, hidden: tab.hidden },
    ...(sender && { sender }),
  })!;
  const rough = window.video.freezes! > 0 || window.tab.gapMs! > GAP_BAD_MS || window.audio.concealedPct! > CONCEALED_BAD_PCT;
  window.state = tab.hidden ? "hidden" : tab.changed ? "changed" : tab.idle ? "idle" : rough ? "bad" : "ok";
  return { window, rough: rough && window.state !== "bad" };
}

const median = (list: number[]) => {
  const sorted = [...list].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

function summarize(seen: { window: StatsWindow; rough: boolean }[]): Summary {
  const count = (state: StatsWindow["state"]) => seen.filter((s) => s.window.state === state).length;
  // Paused and background windows are all zeros: they would hide what playing looks like.
  const played = seen.map((s) => s.window).filter((w) => w.state !== "idle" && w.state !== "hidden");
  const medians = (block: Block) => Object.fromEntries(Object.keys(FIELDS[block]).flatMap((name) => {
    const values = played.flatMap((w) => (w[block] as Record<string, number> | undefined)?.[name] ?? []);
    return values.length ? [[name, median(values)]] : [];
  }));
  return {
    windows: seen.length, bad: count("bad"), changed: count("changed"), idle: count("idle"), hidden: count("hidden"), rough: seen.filter((s) => s.rough).length,
    ...Object.fromEntries((Object.keys(FIELDS) as Block[]).map((block) => [block, medians(block)])),
  } as Summary;
}

/** Gathers windows and posts at most once per POST_GAP_MS. A failed post is dropped. */
export function createReporter(post: (body: StatsBody) => Promise<unknown>, now: () => number = Date.now) {
  let postedAt = -Infinity;
  let out: StatsWindow[] = [], bad = 0;
  let seen: { window: StatsWindow; rough: boolean }[] = [];
  let since: number | null = null;
  let before: StatsWindow | null = null;
  const flush = () => {
    const t = now();
    const due = since !== null && t - since >= SUMMARY_MS;
    if (t - postedAt < POST_GAP_MS || (!out.length && !due)) return;
    const body: StatsBody = { ...(out.length && { windows: out }), ...(due && { summary: summarize(seen) }) };
    postedAt = t;
    out = [];
    bad = 0;
    if (due) [seen, since] = [[], null];
    void post(body).catch((e: Error) => console.warn(`video stats: a post was dropped: ${e.message}`));
  };
  return {
    add(window: StatsWindow, rough = false) {
      since ??= now();
      seen.push({ window, rough });
      if (window.state === "bad" && bad < BAD_PER_POST) {
        if (before && !out.includes(before)) out.push(before);
        out.push(window);
        bad++;
      }
      before = window;
      flush();
    },
    flush,
  };
}

/**
 * Watches one connection. The receiver tells it what it sees; `tick` closes a window every `windowMs` and hands it to
 * `report`.
 */
export function createRecorder(report: ReturnType<typeof createReporter>, windowMs: number, tickMs: number) {
  let prev: Totals | null = null;
  let reading = false;
  let frameAt: number | null = null, tickedAt: number | null = null, quietUntil = 0;
  let playing = false, video: number | undefined, sender: string | null = null;
  let hidden = false, changed = false, idle = false, gapMs = 0, lateMs = 0;
  /** The tab is in the background now. */
  let away = false;

  const gap = () => {
    if (playing && !away && frameAt !== null) gapMs = Math.max(gapMs, Date.now() - frameAt);
  };
  const visibility = () => {
    away = document.visibilityState === "hidden";
    hidden ||= away;
    frameAt = null;
  };
  if (typeof document !== "undefined") document.addEventListener?.("visibilitychange", visibility);

  const takeSender = (): Sender | null => {
    const raw = sender;
    sender = null;
    if (raw === null) return null;
    try {
      return cleanSender((JSON.parse(raw) as { stats?: unknown } | null)?.stats);
    } catch {
      return null; // not the sender's: dropped
    }
  };

  return {
    frame() {
      gap();
      frameAt = Date.now();
    },
    place(next: { playing: boolean; rect: unknown; video?: number }) {
      const now = Date.now();
      const plays = next.playing && !!next.rect;
      if (next.video !== video) {
        changed ||= video !== undefined;
        if (video !== undefined) quietUntil = now + SETTLE_MS;
        video = next.video;
        frameAt = null;
      }
      if (plays !== playing) {
        idle = true;
        quietUntil = now + SETTLE_MS;
        playing = plays;
        frameAt = plays ? now : null;
      }
    },
    /** The page's numbers, still unread: only the newest is kept. */
    sender(raw: string) {
      sender = raw;
    },
    async tick(peer: { getStats?: () => Promise<Parameters<typeof readTotals>[0]> }) {
      const now = Date.now();
      if (tickedAt !== null) lateMs = Math.max(lateMs, now - tickedAt - tickMs);
      tickedAt = now;
      if (typeof document !== "undefined") hidden ||= away = document.visibilityState === "hidden";
      if (reading || !peer.getStats || (prev && now - prev.at < windowMs)) return;
      reading = true;
      try {
        const next = readTotals(await peer.getStats(), Date.now());
        gap();
        if (prev) {
          const quiet = idle || !playing || quietUntil > prev.at;
          const { window, rough } = diffWindow(prev, next, { gapMs, lateMs, hidden, changed, idle: quiet }, takeSender());
          report.add(window, rough);
        }
        prev = next;
        hidden = away;
        changed = idle = false;
        gapMs = lateMs = 0;
      } catch (e) {
        console.warn(`video stats: the connection could not be read: ${(e as Error).message}`);
      } finally {
        reading = false;
      }
    },
    close() {
      if (typeof document !== "undefined") document.removeEventListener?.("visibilitychange", visibility);
      report.flush();
    },
  };
}
