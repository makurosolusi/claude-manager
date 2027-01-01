// Proof of finished work: a picture (with an optional earlier one), a video or sound a manager shares with `proof_share`.
// Shared by the host, the MCP server, the transcript reader and the page, so it imports nothing.

export const PROOF_TOOL = "mcp__cm__proof_share";
export const CAPTION_MAX = 200;
/** Key only a proof result has: the transcript reader tells such a line by it. */
export const PROOF_MARK = "cmProof";

/** One stored file and when it was made (its source file's last change), in ms since the epoch. */
export interface ProofFile {
  file: string;
  at: number;
}

/** One sound of an audio proof. */
export interface ProofTrack extends ProofFile {
  /** What tells it from the others, in the owner's language; absent when it is the only one and has none. */
  title?: string;
  /** Its length, when ffmpeg could read it. */
  ms?: number;
  /** Its loudness over its length: WAVE_LEVELS letters from `k` (silent) to `t` (loud). No hex digit: a run of a to f looks like a hex key to the masking. */
  wave?: string;
}

export const TRACKS_MAX = 5;
export const TRACK_TITLE_MAX = 40;
export const WAVE_LEVELS = 48;

export interface Proof {
  /** The row in `task_proofs`. */
  cmProof: number;
  task: number;
  kind: "picture" | "video" | "audio";
  caption: string;
  before?: ProofFile;
  /** Of an audio proof: its first track. */
  after: ProofFile;
  /** An audio proof only: 1 to TRACKS_MAX sounds, in the order they play. */
  tracks?: ProofTrack[];
  /** Pixels of `after` (a video: of its still), so its frame is sized before it loads; absent on an older proof. */
  width?: number;
  height?: number;
  /** `before` is a picture the owner attached, not one taken of the work. */
  beforeFrom?: "owner";
  /** `after` is cropped to a part of the screen. */
  part?: true;
  /** A video's still picture and length, when ffmpeg could read them. */
  poster?: string;
  ms?: number;
  /** For the manager only (the card ignores it): what could not be done to the file. */
  note?: string;
}

/** A proof as a task's or request's details list it. */
export interface SharedProof extends Proof {
  /** When it was shared, in ms since the epoch. */
  at: number;
  /** The title of the step it was shared on; absent when it is of the work itself. */
  step?: string;
}

/** The newest proofs of a piece of work; `total` counts the ones left out too. */
export interface ProofList {
  items: SharedProof[];
  total: number;
}

/** A rectangle in pixels of a picture. */
export interface ProofArea { x: number; y: number; width: number; height: number }

export interface ProofShareArgs {
  managerId: string;
  task: number;
  /** Absolute or `~/` path of the picture, video or sound; left out with `tracks`. */
  after?: string;
  /** Sounds to compare, 1 to TRACKS_MAX; each has a title when there are several. */
  tracks?: { file: string; title?: string }[];
  /** Absolute or `~/` path of the earlier picture; absent: one is looked for (proofs.before.ts); `"none"`: share without. */
  before?: string;
  caption: string;
  /** The part of `after` to show. */
  area?: ProofArea;
}

const isFile = (v: unknown): v is ProofFile => !!v && typeof (v as ProofFile).file === "string" && Number.isFinite((v as ProofFile).at);

const isSide = (v: unknown): boolean => v === undefined || (typeof v === "number" && Number.isFinite(v) && v > 0);

const isTrack = (v: unknown): boolean => {
  if (!isFile(v)) return false;
  const { title, ms, wave } = v as ProofTrack;
  return (title === undefined || typeof title === "string") && (ms === undefined || (Number.isFinite(ms) && ms >= 0))
    && (wave === undefined || (typeof wave === "string" && wave.length === WAVE_LEVELS && /^[k-t]+$/.test(wave)));
};

/** The tracks of an audio proof: 1 to TRACKS_MAX of them, every one whole. */
export const isTracks = (v: unknown): v is ProofTrack[] => Array.isArray(v) && v.length >= 1 && v.length <= TRACKS_MAX && v.every(isTrack);

/** The proof a `proof_share` result line holds, or null for any other text (an error message, a cut line). */
export function parseProof(text: string | undefined): Proof | null {
  if (!text?.startsWith(`{"${PROOF_MARK}":`)) return null;
  let v: Partial<Proof>;
  try {
    v = JSON.parse(text) as Partial<Proof>;
  } catch {
    return null; // a cut or edited line is no proof; the step row still shows the text
  }
  const kindOk = v.kind === "picture" || v.kind === "video" || (v.kind === "audio" && isTracks(v.tracks));
  const extrasOk = (v.poster === undefined || typeof v.poster === "string") && (v.ms === undefined || Number.isFinite(v.ms))
    && (v.beforeFrom === undefined || v.beforeFrom === "owner") && (v.part === undefined || v.part === true)
    && isSide(v.width) && isSide(v.height);
  return kindOk && extrasOk && typeof v.caption === "string" && isFile(v.after) && (v.before === undefined || isFile(v.before)) ? (v as Proof) : null;
}
