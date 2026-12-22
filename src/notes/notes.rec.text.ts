import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import { accessPrint, basesOf } from "../speech/speech.address.ts";
import { canDo, NO_KEY, SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { customOpen, speechSettings } from "../speech/speech.config.ts";
import type { SpeechHealth } from "../speech/speech.health.ts";
import { SAY, transcribe } from "../speech/speech.listen.ts";
import { liveCapUsd } from "../speech/speech.live.config.ts";
import { capReached } from "../speech/speech.live.meter.ts";
import type { SpeechProviderId, UsageRow } from "../speech/speech.types.ts";
import { monthRows } from "../speech/speech.usage.ts";
import { listenLang } from "../telegram/telegram.lang.ts";
import { listenModelOf } from "../telegram/telegram.listen.ts";
import { readRecording, saveSegmentText, segmentAudio, updateRecording } from "./notes.rec.store.ts";
import { REC_RETRY_MAX, type RecPrice, type RecSegment, type RecWhy, type Recording } from "./notes.rec.types.ts";

// The segments of an ended recording become text: two at a time, each result stored at once, so whatever stops the work (no key, the
// monthly cap, a provider that is down, a restart) costs nothing twice. Segments keep the text as it was heard; words repeated by a
// forced cut are dropped where the text is read (`textLines`), because the neighbour may be written later.

export interface RecTextDeps {
  config: () => Config;
  /** The provider's saved key, null when none. */
  key: (id: SpeechProviderId) => Promise<string | null>;
  /** Per process, across rounds. */
  health: SpeechHealth;
  /** Writes a usage row (appendUsage). */
  usage: (row: UsageRow) => void | Promise<void>;
  /** Usage rows since a time (readUsage), for the monthly cap. */
  rows: (sinceMs: number) => Promise<UsageRow[]>;
  log: (line: string) => void;
  /** Aborted (the host is stopping): no further segment is started. */
  signal?: AbortSignal;
  fetch?: typeof fetch;
  now?: () => number;
}
export type RecTextResult = { state: "done" } | { state: "waiting"; why: RecWhy };

/** Segments sent at the same time. */
const LANES = 2;
/** Audio every provider refused to read is tried again only this often: waiting does not repair it. */
const UNREADABLE_RETRIES = 2;
const MONTH_MS = 31 * 24 * 60 * 60_000;
/** The states in which segments may be written; any other one means the recording goes on or its audio is gone. */
const WORKING = ["writing", "waiting"] as const;
const isWorking = (rec: Recording): boolean => (WORKING as readonly string[]).includes(rec.state);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Providers, keys and models as they are now. No language is sent, so a mixed meeting works; the owner's only helps to pick the model. */
async function openSpeech(d: RecTextDeps) {
  const c = d.config();
  const order = speechSettings(c).listen.filter((id) => canDo(id, "listen"));
  const base = basesOf(order, c);
  const keys = new Map(await Promise.all(order.map(async (id) => [id, (await d.key(id)) || (id === "server" && customOpen(c) ? NO_KEY : null)] as const)));
  const print = (id: SpeechProviderId) => (keys.get(id) ? accessPrint(id, keys.get(id)!, base[id] ?? "") : null);
  const lang = listenLang(managersSettings(c).settings.ownerLanguage);
  const statuses = () => order.map((id) => d.health.view(id, print(id)).status);
  return {
    order, base, keys, print,
    model: (id: SpeechProviderId, key: string) => listenModelOf(c, id, lang, key, { base, fetch: d.fetch, log: d.log }),
    /** False when only the owner can help: no key, or every key was refused. */
    hasKey: () => statuses().some((s) => s !== "needs-key" && s !== "refused"),
    ready: () => statuses().includes("ready"),
  };
}

/** The provider that will really be used next and its price; null when none has a working key. */
export async function priceNow(d: RecTextDeps): Promise<RecPrice | null> {
  const s = await openSpeech(d);
  for (const id of d.health.plan(s.order, s.print)) {
    const m = await s.model(id, s.keys.get(id)!);
    if (m) return { provider: SPEECH_PROVIDERS[id].name, usdPerHour: m.price?.unit === "audio-hour" ? m.price.usd : null };
  }
  return null;
}

/** This month's live sessions and recordings together have reached speech.monthlyCapUsd. */
async function atCap(d: RecTextDeps): Promise<boolean> {
  const now = (d.now ?? Date.now)();
  const mine = monthRows(await d.rows(now - MONTH_MS), now).filter((r) => r.role === "live" || r.rec);
  return capReached(mine.reduce((n, r) => n + (r.usd ?? 0), 0), liveCapUsd(d.config()));
}

/** One more failed try; past `retries` the segment is given up. */
const afterTry = (s: RecSegment, retries: number): Pick<RecSegment, "state" | "tries"> => ({ state: s.tries + 1 > retries ? "failed" : "new", tries: s.tries + 1 });

/** One round over the segments without text; each is tried once, or again when it grew meanwhile. */
async function round(note: string, d: RecTextDeps): Promise<RecTextResult> {
  const first = readRecording(note);
  if (isWorking(first) && !first.segs.some((s) => s.state === "new")) return { state: "done" };
  const speech = await openSpeech(d);
  if (!speech.hasKey()) return { state: "waiting", why: "no-key" };

  // every other round starts from the end, so bad segments at one end can't hold back the rest
  const fromEnd = (first.segs.find((s) => s.state === "new")?.tries ?? 0) % 2 === 1;
  const tried = new Set<number>();
  let wrote = false;
  let down = false;
  let stop: RecWhy | null = null;

  const take = (): { seg: RecSegment; overCap: boolean } | null => {
    if (stop || d.signal?.aborted) return null;
    const rec = readRecording(note); // read again each time: a late part can have reopened the recording
    if (!isWorking(rec)) return null;
    const open = rec.segs.filter((s) => s.state === "new" && !tried.has(s.n));
    const seg = fromEnd ? open.at(-1) : open[0];
    if (!seg) return null;
    tried.add(seg.n);
    return { seg, overCap: rec.overCap };
  };

  const missed = (seg: RecSegment, bytes: number, retries: number): void => {
    if (!isWorking(readRecording(note))) return;
    if (!saveSegmentText(note, seg.n, bytes, { ...afterTry(seg, retries), text: null, usd: null })) tried.delete(seg.n);
  };

  const write = async (seg: RecSegment): Promise<void> => {
    const file = segmentAudio(note, seg.n);
    let audio = new Uint8Array();
    try {
      if (file) audio = new Uint8Array(await Bun.file(file.path).slice(0, file.bytes).arrayBuffer());
    } catch (err) {
      d.log(`recording ${note}: segment ${seg.n} not read: ${messageOf(err)}`);
      return missed(seg, seg.bytes, REC_RETRY_MAX);
    }
    if (!file || !audio.length) {
      d.log(`recording ${note}: segment ${seg.n} has no audio file`);
      return missed(seg, seg.bytes, 0);
    }
    const calls: UsageRow[] = [];
    const heard = await transcribe(audio, file.mime, { seconds: seg.ms / 1000 }, {
      order: speech.order, key: (id) => speech.keys.get(id) ?? null, lang: "", keepEdges: true, base: speech.base, model: speech.model, health: d.health, fetch: d.fetch, now: d.now, log: d.log,
      usage: (row) => {
        calls.push(row);
        return d.usage({ ...row, try: true, rec: true });
      },
    });
    const paid = calls.find((r) => r.ok);
    if (paid) {
      // stored in any state: a segment that did not grow keeps the text that was paid for, also when the recording goes on
      const text = "text" in heard ? heard.text : null;
      if (saveSegmentText(note, seg.n, file.bytes, { state: text ? "done" : "silent", tries: seg.tries, text, usd: paid.usd })) wrote = true;
      else tried.delete(seg.n);
      return;
    }
    if (!speech.hasKey()) {
      stop ??= "no-key";
      return;
    }
    const why = "why" in heard ? heard.why : "";
    const unreadable = calls.length > 0 && calls.every((r) => r.cls === "input");
    missed(seg, file.bytes, why === SAY.big || why === SAY.type ? 0 : unreadable ? UNREADABLE_RETRIES : REC_RETRY_MAX);
    if (!speech.ready()) {
      down = true;
      stop ??= "retry";
    }
  };

  const lane = async (): Promise<void> => {
    try {
      for (let next = take(); next; next = take()) {
        if (!next.overCap && (await atCap(d))) {
          stop ??= "cap";
          return;
        }
        await write(next.seg);
      }
    } catch (err) {
      stop ??= "retry"; // the other lane ends its segment and stops too
      d.log(`recording ${note}: writing the text stopped: ${messageOf(err)}`);
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));

  // Nobody answered at all: the round counts for every segment, else a long recording would wait REC_RETRY_MAX rounds per pair.
  if (down && !wrote) {
    updateRecording(note, WORKING, (rec) => {
      for (const s of rec.segs) if (s.state === "new" && !tried.has(s.n)) Object.assign(s, afterTry(s, REC_RETRY_MAX));
    });
  }
  const last = readRecording(note);
  if (isWorking(last) && !last.segs.some((s) => s.state === "new")) return { state: "done" };
  return { state: "waiting", why: stop ?? "retry" };
}

const queue = new Map<string, Promise<RecTextResult>>();

/**
 * Writes the text of every segment that has none (state "new"). `done`: each one is written, silent or given up. `waiting`: call again
 * later, only what is missing is sent then. Never rejects. When the recording was reopened it stops with "retry" and leaves the state
 * alone. Two calls for one note run one after the other, so no segment is paid for twice.
 */
export function writeText(rec: Pick<Recording, "note">, d: RecTextDeps): Promise<RecTextResult> {
  const { note } = rec;
  const mine = (queue.get(note) ?? Promise.resolve()).then(() => round(note, d)).catch((err: unknown): RecTextResult => {
    d.log(`recording ${note}: the text could not be written: ${messageOf(err)}`);
    return { state: "waiting", why: "retry" };
  }).finally(() => {
    if (queue.get(note) === mine) queue.delete(note);
  });
  queue.set(note, mine);
  return mine;
}

/** Most words a forced cut (1 s of overlap) can repeat. */
export const OVERLAP_WORDS = 6;
/** Clock difference between two recorders below which the next segment still follows directly. */
const OVERLAP_SLACK_MS = 1000;
/** A hole in the audio longer than this is shown. */
export const GAP_MS = 10_000;

const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean);
const bareWord = (w: string): string => w.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, "");

/** `next` without the first words that repeat the last words of `prev` (at most OVERLAP_WORDS, the longest match). */
export function dropRepeated(prev: string, next: string): string {
  const before = wordsOf(prev).slice(-OVERLAP_WORDS).map(bareWord);
  const words = wordsOf(next);
  for (let n = Math.min(before.length, words.length); n > 0; n--) {
    if (before.slice(-n).every((w, i) => w !== "" && w === bareWord(words[i]!))) return words.slice(n).join(" ");
  }
  return next;
}

export type RecLine =
  | { kind: "text"; n: number; at: number; text: string }
  /** Recorded, but without text: not written yet or given up. */
  | { kind: "missing"; n: number; at: number }
  /** Nothing was recorded between these times. */
  | { kind: "gap"; from: number; to: number };

/** The recording in order: a paragraph per segment with its start time, what has no text, and holes. Silent segments are left out. */
export function textLines(rec: Pick<Recording, "segs">): RecLine[] {
  const out: RecLine[] = [];
  let end: number | null = null;
  rec.segs.forEach((s, i) => {
    const prev = rec.segs[i - 1];
    if (end !== null && s.at - end > GAP_MS) out.push({ kind: "gap", from: end, to: s.at });
    end = Math.max(end ?? 0, s.at + s.ms);
    if (s.state === "silent") return;
    if (s.state !== "done" || !s.text) {
      out.push({ kind: "missing", n: s.n, at: s.at });
      return;
    }
    const follows = prev?.cut === "hard" && s.at <= prev.at + prev.ms + OVERLAP_SLACK_MS;
    const text = follows && prev.text ? dropRepeated(prev.text, s.text) : s.text;
    if (text) out.push({ kind: "text", n: s.n, at: s.at, text });
  });
  return out;
}

/** "14:02", in this computer's time zone. */
export function clockOf(ms: number): string {
  const t = new Date(ms);
  return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

/** The full text for the page: "14:02 words…" per paragraph, a blank line between them; "" when no words were heard. */
export function fullText(rec: Pick<Recording, "segs">): string {
  const lines = textLines(rec);
  if (!lines.some((l) => l.kind !== "gap")) return "";
  return lines.map((l) => {
    if (l.kind === "gap") return `Not recorded ${clockOf(l.from)}-${clockOf(l.to)}`;
    return `${clockOf(l.at)} ${l.kind === "text" ? l.text : "(no text for this part)"}`;
  }).join("\n\n");
}
