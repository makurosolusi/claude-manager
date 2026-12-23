// Shapes and limits of a recording that belongs to a note (docs/plans/record-to-note.md), shared by the host, the server and the web.
// Types and constants only. A recording is a row of short segments, each one playable by itself; a segment grows by numbered parts.
// Speaker names or a second audio source can later be optional fields of RecSegment.

/** Largest part the upload route takes. */
export const REC_PART_MAX_BYTES = 2 * 1024 * 1024;
/** Recorded time (pauses not counted) after which a recording finishes itself, and when the bar starts to warn. */
export const REC_MAX_MS = 3 * 60 * 60_000;
export const REC_WARN_MS = REC_MAX_MS - 10 * 60_000;
/** Free disk below which a recording does not start, and below which a running one finishes itself. */
export const REC_START_FREE_BYTES = 1024 ** 3;
export const REC_KEEP_FREE_BYTES = 500 * 1024 ** 2;
/** A recording that hears nothing from its browser finishes itself after this long; a paused one after REC_PAUSE_MAX_MS. */
export const REC_IDLE_MS = 10 * 60_000;
export const REC_PAUSE_MAX_MS = 2 * 60 * 60_000;
/** Most segments one recording can hold (their files are 0001 to 9999). */
export const REC_SEGMENTS_MAX = 9999;
/** A failed segment is tried again this often, this many times; then the owner gets "Try again". */
export const REC_RETRY_EVERY_MS = 5 * 60_000;
export const REC_RETRY_MAX = 12;
/** The summary is refused above this many characters of text. */
export const REC_TEXT_MAX_CHARS = 400_000;
/** Longest correction of one segment (30 to 60 seconds of speech). */
export const REC_FIX_MAX = 5000;
/** Audio of a trashed note goes after this long. */
export const REC_TRASH_KEEP_MS = 30 * 24 * 60 * 60_000;
/** A staged part the host never took (it was down) goes after this long; the browser stages it anew when it sends it again. */
export const REC_STAGED_KEEP_MS = 10 * 60_000;

/**
 * `recording` and `paused` are the active states; at most one recording is in them. After the end: `held` (nothing is sent until the
 * owner clicks "Write the text"), `writing` (segments become text), `waiting` (stopped for now, `why` says for what), `summarising`,
 * `ready` (nothing left to do; failed segments or a failed summary can still be there, see `segs` and `summary`).
 */
export type RecState = "recording" | "paused" | "held" | "writing" | "waiting" | "summarising" | "ready";
/** Why a recording is `held` (private: a private or hidden project) or `waiting` (no-key, cap: the monthly cap, retry: the provider failed); too-long: `ready` without a summary. */
export type RecWhy = "private" | "no-key" | "cap" | "retry" | "too-long";
/** What ended it: the owner, silence from the browser or a long pause (idle), REC_MAX_MS (limit), or a nearly full disk. */
export type RecEnd = "owner" | "idle" | "limit" | "disk";
/** Where a segment was cut: at a pause in the speech, by force (the next segment repeats its last second), or because recording stopped there. */
export type RecCut = "pause" | "hard" | "end";

export interface RecSegment {
  /** 1, 2, 3, … without holes; also the file name. */
  n: number;
  /** As the recorder named it, e.g. `audio/webm;codecs=opus`. */
  mime: string;
  /** When it started, epoch ms by the browser's clock. Every part of a segment carries the same value: it tells two recorders apart. */
  at: number;
  /** Its length so far. */
  ms: number;
  /** Audio bytes that count; anything past them in the file is an unfinished write. Kept after "delete audio". */
  bytes: number;
  /** Parts stored so far. */
  parts: number;
  /** No more parts come; `cut` is set from then on. */
  closed: boolean;
  cut: RecCut | null;
  /** Its text: not written yet, written, no words in it, or given up. */
  state: "new" | "done" | "silent" | "failed";
  tries: number;
  /** As it was heard; a correction never changes it. */
  text: string | null;
  /** The owner's correction of `text`: the line reads like this everywhere (textLines). Absent = none; a new part of the segment clears it. */
  fixed?: string;
  /** What writing its text cost; null when not written or when the price is unknown. */
  usd: number | null;
}

/** `rec.json`: everything known about the recording of note `note`. Times are ISO strings by the host's clock. */
export interface Recording {
  v: 1;
  note: string;
  project: string;
  state: RecState;
  startedAt: string;
  /** The last part or state change from the browser (what REC_IDLE_MS counts from). */
  lastAt: string;
  endedAt: string | null;
  ended: RecEnd | null;
  segs: RecSegment[];
  why: RecWhy | null;
  audio: "kept" | "deleted";
  /** The owner chose "Write it anyway" over the monthly cap. */
  overCap: boolean;
  /** Since when the host has seen the note in the trash (REC_TRASH_KEEP_MS counts from it); null while the note is there. */
  trashedAt: string | null;
  /**
   * `hash`: of the block last written into the note, to see whether the owner changed it. `sources`: where the bullets of that block were
   * said; absent on a summary from before 3.32.
   */
  summary: { state: "none" | "done" | "failed"; hash: string | null; usd: number | null; sources?: RecSource[] };
}

/**
 * Where one bullet of the summary was said. `text`: the bullet as it was written into the note, a task with its name in brackets, so a
 * bullet the owner changed matches none. `segs`: segment numbers, ascending, at least one. A bullet without a source has no entry.
 */
export interface RecSource { text: string; segs: number[] }

/** What the model returns for the summary, after cleaning. Written into the note; of it only `sources` is stored in rec.json. */
export interface RecSummary {
  title: string;
  discussed: string[];
  decisions: string[];
  tasks: { text: string; who: string | null }[];
  /** In the order of the note. */
  sources: RecSource[];
}

/** What a note row shows (`NoteMeta.recording`). */
export interface RecBrief { seconds: number; state: RecState }

/** The provider that will really be used next (`provider` is its display name); `usdPerHour` null = cost unknown. */
export interface RecPrice { provider: string; usdPerHour: number | null }

/** The recording that runs or is paused, for the bar on every page. */
export interface RecActive {
  note: string;
  project: string;
  /** The note's title. */
  title: string;
  state: "recording" | "paused";
  startedAt: string;
  lastAt: string;
  seconds: number;
  /** The number a new recorder (Continue after a reload) starts with. */
  nextSeg: number;
}

/** GET /api/recordings/active. `price` null = no provider has a key. */
export interface RecActiveResult { active: RecActive | null; price: RecPrice | null }

/** GET /api/recordings/:note. */
export interface RecDetail {
  recording: Recording;
  seconds: number;
  /** Size of the audio on disk; 0 once deleted. */
  bytes: number;
  /** Text and summary so far; null when the cost of any of it is unknown. */
  usd: number | null;
  price: RecPrice | null;
}

/** POST /api/recordings: JSON body. Answers 201 with a RecActive; 409 with code `rec-active` or `rec-disk`. */
export interface RecStartBody { project?: string; title?: string }

/** Query of POST /api/recordings/:note/parts; the body is the raw audio and `mime` its Content-Type. */
export interface RecPartQuery {
  /** Segment and part number, both from 1. */
  seg: number;
  part: number;
  /** RecSegment.at, the same on every part of the segment. */
  at: number;
  /** Length of the segment up to the end of this part. */
  ms: number;
  /** Set on the last part of the segment; only that part may be empty. */
  cut?: RecCut;
}
/**
 * The next part the host takes. gap: send from `expect` on. taken: another recorder already uses this segment number; start a new
 * segment at `expect`. over: the recording has ended or its audio was deleted; stop.
 */
export type RecPartRefused =
  | { ok: false; why: "gap" | "taken"; expect: { seg: number; part: number } }
  | { ok: false; why: "over" };
/** `repeated`: the host had it already. `state` leaves `recording` when this part ended the recording (`ended` says why). */
export interface RecPartTaken { ok: true; repeated: boolean; state: RecState; ended: RecEnd | null; seconds: number }
/** The route sends RecPartTaken as 200 and RecPartRefused as 409. Any other error, also a 409 without `why`, means: send the part again later. */
export type RecPartResult = RecPartTaken | RecPartRefused;

/** POST /api/recordings/:note/state: `{ action }`. */
export type RecAction = "pause" | "resume" | "finish";
/** POST /api/recordings/:note/retry: `text` is also "Write the text" of a held recording; `overCap` is "Write it anyway". */
export interface RecRetryBody { what: "text" | "summary"; overCap?: boolean }
/** Answer of the state and retry routes. */
export interface RecStateResult { state: RecState; ended: RecEnd | null }
/** POST /api/recordings/:note/fix: corrects the text of segment `n` (1 to REC_FIX_MAX characters); `text` null takes the correction back. */
export interface RecFixBody { n: number; text: string | null }
/** `fixed`: the correction as it is stored (one line, spaces trimmed), null when there is none now. */
export interface RecFixResult { ok: true; n: number; fixed: string | null }
/** DELETE /api/recordings/:note/audio. `freed`: bytes. */
export interface RecDropResult { ok: true; freed: number }

/** `code` of a refused recording call (an error with status 409). */
export type RecErrorCode = "rec-active" | "rec-disk" | "rec-over";

/** The recording verbs of the host (the only writer of the recordings folder). 404 no recording for the note, 400 bad input, 409 with a RecErrorCode. */
export interface RecordingVerbs {
  /** Makes the note and starts. `by` is set by the API, as in notes.create. */
  "notes.rec.start": { args: RecStartBody & { by?: string }; result: RecActive };
  /** `staged`: the id `stagePart` gave the server for the bytes. A refused part is an answer, not an error. */
  "notes.rec.part": { args: RecPartQuery & { note: string; mime: string; staged: string }; result: RecPartResult };
  "notes.rec.state": { args: { note: string; action: RecAction }; result: RecStateResult };
  "notes.rec.get": { args: { note: string }; result: RecDetail };
  "notes.rec.active": { args: Record<string, never>; result: RecActiveResult };
  "notes.rec.retry": { args: RecRetryBody & { note: string }; result: RecStateResult };
  /** 409 when the segment has no text. Starts no new summary; the next one reads the correction. */
  "notes.rec.fix": { args: RecFixBody & { note: string }; result: RecFixResult };
  /** Deletes the audio; text and summary stay. */
  "notes.rec.drop": { args: { note: string }; result: RecDropResult };
}
export const REC_VERBS = [
  "notes.rec.start", "notes.rec.part", "notes.rec.state", "notes.rec.get", "notes.rec.active", "notes.rec.retry", "notes.rec.fix", "notes.rec.drop",
] as const satisfies readonly (keyof RecordingVerbs)[];
