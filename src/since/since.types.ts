// "Since you left", the hints of Working now, and their verbs: shapes shared by the host, the server and the page. No node imports.

/** One absence of the owner: he was last here at `from` and came back at `to` (epoch ms). */
export interface Span { from: number; to: number }
/** Away this long, the card offers its lines in two sentences (a model call, on his click only). */
export const SUMMARY_AWAY_MS = 2 * 86_400_000;
export interface SinceSummary { text: string; costUsd: number }

/** A task named in a line; `project` is the folder's name. */
export interface SinceItem { taskId: number; title: string; project: string }
/** `count` is all of them, `items` at most SINCE_ITEMS_MAX. */
export interface SinceList { count: number; items: SinceItem[] }
/** Recorded prices. `about`: a part has no price yet, or work still runs. */
export interface SinceCost { usd: number; about: boolean; items: { project: string; usd: number }[] }

/** What the card shows; null when no absence with news is kept. */
export interface SinceView {
  span: Span;
  finished: SinceList;
  stuck: SinceList;
  /** Things in the "Needs you" list that came up in the span; they are only counted here. */
  newNeeds: number;
  cost: SinceCost | null;
  /** He saw it, or nobody looked in time: kept to be read again, and no news. */
  seen?: true;
}

/** Two or more running helpers of one chat that changed the same file a moment ago. */
export interface Clash { file: string; taskIds: string[] }
/** A running helper well past the usual time of its role. */
export interface Slow { taskId: string; role: string; forMs: number; usualMs: number }
export interface NowHints { clashes: Clash[]; slow: Slow[] }

/** `HostVerbs` extends this. */
export interface SinceVerbs {
  "since.get": { args: Record<string, never>; result: SinceView | null };
  /** He saw the card of the span that began at `from`. False: that span was over already (another device). */
  "since.seen": { args: { from: number }; result: { closed: boolean } };
  "since.now": { args: { managerId: string }; result: NowHints };
}

export const SINCE_VERBS = ["since.get", "since.seen", "since.now"] as const satisfies readonly (keyof SinceVerbs)[];
