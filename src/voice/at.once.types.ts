// "Answer at once" (docs/plans/answer-at-once-build-t2801.md): the shapes the page and the server share. The page imports
// this file, so nothing here may import node.

export type AtOnceKind = "named" | "busy" | "state" | "follow" | "neutral";

/** One sentence the app said for the manager. `after`: uuid of the chat row it stands behind. */
export interface AtOnceItem { id: string; after: string; text: string; at: string; kind: AtOnceKind }

/** What the small model answered. `mark`: W1, T3. */
export type Picked = { do: "look" | "think" | "now"; part: string } | { do: "about"; mark: string } | { do: "open" } | { do: "pass" };

/** A message of his without words of the manager since. `part`: as named for it; null: only his own words are known. */
export interface Waiting { uuid: string; part: string | null; think: boolean; words: string; since: number }

/** `doing`: someone works on it now. `begun`: started, nobody does at the moment. */
export type BoardState = { is: "todo" | "doing" | "begun" | "stuck" | "checked" | "his" } | { is: "later"; until: number } | { is: "done"; at: number };

export interface BoardLine { id: number; label: string; state: BoardState }

/** `lines` are what the model sees; the counts are of the whole board. `own`: the first few open ones that neither wait on him nor are put off. */
export interface Board { lines: BoardLine[]; open: number; his: number; own: BoardLine[] }

/** `board` null: it could not be read, so nothing is known of it. */
export interface Records { waiting: Waiting[]; steps: string[]; board: Board | null; helpers: number }
