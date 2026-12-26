// Proof of finished work: a picture (with an optional earlier one) or a video a manager shares with `proof_share`.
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

export interface Proof {
  /** The row in `task_proofs`. */
  cmProof: number;
  task: number;
  kind: "picture" | "video";
  caption: string;
  before?: ProofFile;
  after: ProofFile;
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
  /** Absolute or `~/` path of the picture or video. */
  after: string;
  /** Absolute or `~/` path of the earlier picture; absent: one is looked for (proofs.before.ts); `"none"`: share without. */
  before?: string;
  caption: string;
  /** The part of `after` to show. */
  area?: ProofArea;
}

const isFile = (v: unknown): v is ProofFile => !!v && typeof (v as ProofFile).file === "string" && Number.isFinite((v as ProofFile).at);

const isSide = (v: unknown): boolean => v === undefined || (typeof v === "number" && Number.isFinite(v) && v > 0);

/** The proof a `proof_share` result line holds, or null for any other text (an error message, a cut line). */
export function parseProof(text: string | undefined): Proof | null {
  if (!text?.startsWith(`{"${PROOF_MARK}":`)) return null;
  let v: Partial<Proof>;
  try {
    v = JSON.parse(text) as Partial<Proof>;
  } catch {
    return null; // a cut or edited line is no proof; the step row still shows the text
  }
  const kindOk = v.kind === "picture" || v.kind === "video";
  const extrasOk = (v.poster === undefined || typeof v.poster === "string") && (v.ms === undefined || Number.isFinite(v.ms))
    && (v.beforeFrom === undefined || v.beforeFrom === "owner") && (v.part === undefined || v.part === true)
    && isSide(v.width) && isSide(v.height);
  return kindOk && extrasOk && typeof v.caption === "string" && isFile(v.after) && (v.before === undefined || isFile(v.before)) ? (v as Proof) : null;
}
