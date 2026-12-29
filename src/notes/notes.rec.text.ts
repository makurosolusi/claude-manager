import type { Config } from "../config/config.store.ts";
import { SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { localHere } from "../speech/local/local.here.ts";
import type { LocalFiles } from "../speech/local/local.ready.ts";
import { ownLang } from "../speech/speech.config.ts";
import type { SpeechHealth } from "../speech/speech.health.ts";
import { SAY, transcribe } from "../speech/speech.listen.ts";
import { localListener } from "../speech/speech.local.ts";
import type { UsageRow } from "../speech/speech.types.ts";
import { readRecording, saveSegmentText, segmentAudio, updateRecording } from "./notes.rec.store.ts";
import { REC_RETRY_MAX, type RecPrice, type RecSegment, type RecWhy, type Recording } from "./notes.rec.types.ts";

// The segments of an ended recording become text, written by this computer: two at a time, each result stored at once, so whatever
// stops the work (files still on their way, a restart) loses nothing. Segments keep the text as it was heard; words repeated by a
// forced cut are dropped where the text is read (`textLines`), because the neighbour may be written later.

export interface RecTextDeps {
  config: () => Config;
  /** Per process, across rounds. */
  health: SpeechHealth;
  /** Writes a usage row (appendUsage). */
  usage: (row: UsageRow) => void | Promise<void>;
  log: (line: string) => void;
  /** Aborted (the host is stopping): no further segment is started. */
  signal?: AbortSignal;
  fetch?: typeof fetch;
  now?: () => number;
  /** The files of this computer (tests: never the network). */
  files?: LocalFiles;
}
export type RecTextResult = { state: "done" } | { state: "waiting"; why: RecWhy };

/** Segments written at the same time. */
const LANES = 2;
/** Audio that could not be read is tried again only this often: waiting does not repair it. */
const UNREADABLE_RETRIES = 2;
/** The states in which segments may be written; any other one means the recording goes on or its audio is gone. */
const WORKING = ["writing", "waiting"] as const;
const isWorking = (rec: Recording): boolean => (WORKING as readonly string[]).includes(rec.state);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** False when this computer can't write it down at all: no engine here, or none that hears the owner's language. */
const canWrite = (lang: string): boolean => localHere() && localListener(lang) !== undefined;

/** Who writes the text, and that it costs nothing; null when nobody can. */
export async function priceNow(d: Pick<RecTextDeps, "config">): Promise<RecPrice | null> {
  return canWrite(ownLang(d.config())) ? { provider: SPEECH_PROVIDERS.local.name, usdPerHour: 0 } : null;
}

/** One more failed try; past `retries` the segment is given up. */
const afterTry = (s: RecSegment, retries: number): Pick<RecSegment, "state" | "tries"> => ({ state: s.tries + 1 > retries ? "failed" : "new", tries: s.tries + 1 });

/** One round over the segments without text; each is tried once, or again when it grew meanwhile. */
async function round(note: string, d: RecTextDeps): Promise<RecTextResult> {
  const first = readRecording(note);
  if (isWorking(first) && !first.segs.some((s) => s.state === "new")) return { state: "done" };
  const lang = ownLang(d.config());
  if (!canWrite(lang)) return { state: "waiting", why: "no-key" }; // the recording stays, nothing was tried

  // every other round starts from the end, so bad segments at one end can't hold back the rest
  const fromEnd = (first.segs.find((s) => s.state === "new")?.tries ?? 0) % 2 === 1;
  const tried = new Set<number>();
  let wrote = false;
  let down = false;
  let stop: RecWhy | null = null;

  const take = (): RecSegment | null => {
    if (stop || d.signal?.aborted) return null;
    const rec = readRecording(note); // read again each time: a late part can have reopened the recording
    if (!isWorking(rec)) return null;
    const open = rec.segs.filter((s) => s.state === "new" && !tried.has(s.n));
    const seg = fromEnd ? open.at(-1) : open[0];
    if (!seg) return null;
    tried.add(seg.n);
    return seg;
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
      lang, keepEdges: true, health: d.health, fetch: d.fetch, now: d.now, log: d.log, files: d.files,
      usage: (row) => {
        calls.push(row);
        return d.usage({ ...row, try: true, rec: true });
      },
    });
    const answered = calls.find((r) => r.ok);
    if (answered) {
      // stored in any state: a segment that did not grow keeps its text, also when the recording goes on
      const text = "text" in heard ? heard.text : null;
      if (saveSegmentText(note, seg.n, file.bytes, { state: text ? "done" : "silent", tries: seg.tries, text, usd: answered.usd })) wrote = true;
      else tried.delete(seg.n);
      return;
    }
    if ("why" in heard && heard.filesComing) {
      stop ??= "retry"; // this computer's files are still on their way: no try of the segment
      return;
    }
    const why = "why" in heard ? heard.why : "";
    const unreadable = calls.length > 0 && calls.every((r) => r.cls === "input");
    missed(seg, file.bytes, why === SAY.big || why === SAY.type ? 0 : unreadable ? UNREADABLE_RETRIES : REC_RETRY_MAX);
    if (d.health.view("local", "local").status !== "ready") {
      down = true;
      stop ??= "retry";
    }
  };

  const lane = async (): Promise<void> => {
    try {
      for (let next = take(); next; next = take()) await write(next);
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
 * alone. Two calls for one note run one after the other, so no segment is written twice.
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

export { clockOf, dropRepeated, fullText, type RecLine, textLines } from "./notes.rec.lines.ts";
