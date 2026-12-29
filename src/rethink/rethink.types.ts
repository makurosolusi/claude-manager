// Shapes of "thinking again" (docs/plans/rethink-t2256.md): when a request goes round in circles, and the note that opens the
// way again. Types only, no node imports, so the host, the hook and the web can all import it.

/** A worker about to be started for a task. */
export interface Launch { taskId: number; role: string; brief: string; at: number }

/**
 * Something the owner wrote himself on the request. `pressed`: with the button "Not right yet", so it says "still wrong" whatever the words.
 * `stillWrong`: what the manager said when it filed the message; absent when nobody said.
 */
export interface Words { at: number; text: string; pressed?: true; stillWrong?: boolean }

/** One finished or running round of a coder or debugger. */
export interface Round {
  taskId: number;
  /** It belongs to the launch's request; false for another request of the same project. */
  onRequest: boolean;
  role: string;
  model: string | null;
  goal: string;
  /** Masked head of its brief (the track record keeps 300 characters); "" when unknown. */
  brief: string;
  /** Edited files, a worktree's path read as the path in the project. */
  files: string[];
  at: number;
  endedAt: number | null;
  /** Every time it ended, oldest first: a resume opens it again and `endedAt` moves to the last one. */
  ends: number[];
  outcome: string | null;
  /** When it was known to have failed: it ended FAILED, a review failed it, or it was reverted. */
  failedAt: number | null;
}

/** What the rule looks at. */
export interface Facts {
  /** The top of the launch's parent chain; null when the task is unknown. */
  request: { id: number; title: string } | null;
  /** Everything he wrote on the request, oldest first. */
  words: Words[];
  /** Rounds on the request (all of them) and in its project (the last days), oldest first. */
  rounds: Round[];
  /** The newest note, skip or started trial of the request; 0 without one. Only what is newer counts. */
  openedAt: number;
}

export type StuckWhy = "owner" | "failed" | "repaired";

export interface Stuck {
  why: StuckWhy[];
  words: Words[];
  failed: { at: number; role: string; goal: string }[];
  file?: { path: string; times: number };
  /** The newest thing that counted. */
  newestAt: number;
}

export interface Source { date: string; url: string; says: string }

export interface Way { n: number; name: string; chance: number; cost: string; proof: string; unusual: boolean }

export type WayState = "trying" | "worked" | "failed" | "open";

export interface Trial { way: number; worksWhen: string; stopWhen: string }

/** A note as the manager wrote it, checked. */
export interface Note { why: string; rootCause: string; sources: Source[]; ways: Way[]; firstTrial: Trial }

export interface NoteView {
  id: number;
  at: number;
  rootCause: string;
  sources: Source[];
  ways: (Way & { state: WayState; learned?: string })[];
  firstTrial: Trial;
  /** Its links could not be opened when it was saved: there was no network. */
  linksUnchecked?: true;
}

/** What the request's window shows; notes and skips newest first. */
export interface RethinkView { notes: NoteView[]; skips: { at: number; why: string }[] }

/** Estimates against results, over every trial that ended. */
export interface Estimates { n: number; worked: number; said: number }
