// The "Needs you" list and the stored questions to the owner: shapes and host verbs (docs/plans/improve-backbone.md §2-4). No node imports.
import type { Task } from "../tasks/tasks.types.ts";
import type { ToolAsk } from "../toolbox/toolbox.asks.ts";

export type NeedKind = "approval" | "question" | "browser" | "crash" | "budget" | "friend" | "tool" | "job" | "finished" | "desktop";

/**
 * What a text of the host is about, as plain data: names, counts, times, a title. Never a secret or a sentence of the host. Pages and
 * hosts of different ages meet, so a code keeps its facts for good: other facts need another code.
 */
export type SayFacts = Record<string, string | number | boolean | null>;
/** The code of a text and its facts, with which the page says it in its own language (src/web/lib/host.say.ts). */
export interface Say { code: string; facts: SayFacts }

/** One thing that waits on the owner. */
export interface NeedItem {
  key: string;
  /** Every key this item stands for; more than one = grouped. */
  keys: string[];
  kind: NeedKind;
  at: number;
  managerId: string | null;
  taskId: number | null;
  title: string;
  detail?: string;
  /** The host's own words in `title` and `detail`. Absent when both are somebody else's, and from a host older than the page. */
  say?: Say;
  tone: "warning" | "danger";
  options?: string[];
  /** One picture file per option, in the same order. */
  pictures?: string[];
  /** The dashboard page a question is about ("#/workspace?card=telegram"). Absent when none, and from a host older than the page. */
  place?: string;
  recommend?: string;
  expiresAt?: number;
  /** The task `taskId` is finished and waits for his check: Accept or Send back. */
  review?: true;
  /** A task parked on him: its status. Absent otherwise, and from a host older than the page. */
  status?: Task["status"];
  canSnooze: boolean;
  /** Kind `tool`: the version and content he is asked about, and what the card says of it. */
  tool?: Pick<ToolAsk, "id" | "version" | "sha256" | "reach" | "purpose"> & { /** The name of the project it was made in; absent when that is hidden. */ madeIn?: string };
  /** What he asked about it, oldest first, the last few. Absent when nothing, and from a host older than the page. */
  asks?: NeedAsk[];
}

/** `sent` = the manager has it or gets it after its current step. */
export type NeedAskState = "sent" | "answered" | "failed";
/** A question of the owner about an item; never an answer to it. Times are epoch milliseconds. */
export interface NeedAsk {
  id: number;
  /** The item's key. */
  key: string;
  /** Who answers. */
  managerId: string;
  text: string;
  at: number;
  state: NeedAskState;
  answer: string | null;
  /** Why it failed, in plain words. */
  why: string | null;
}

/** Where a choice with pictures stands, for its card in the chat. `undoable`: the answer has not gone to the manager. */
export interface PickState { id: number; state: QuestionState; answer: string | null; undoable: boolean }

export interface NeedsView {
  at: number;
  /** Always `items.length`: the one number every badge shows. */
  count: number;
  items: NeedItem[];
  /** How many are snoozed. */
  later: number;
  /** Those by name, the one that is back soonest first. Absent from a host older than the page. */
  laterItems?: { keys: string[]; title: string; say?: Say; until: number }[];
  /** Sources that could not be read: with any here, a count of 0 is not "all clear". */
  partial: NeedKind[];
  /** Requests closed by themselves, for Undo. */
  closed: { batch: string; at: number; tasks: { id: number; title: string }[] }[];
  /** The newest choices with pictures. Absent when none, and from a host older than the page. */
  picks?: PickState[];
}

/** `tool` = filed with `owner_question`; `prose` = found by the host in a reply. */
export type QuestionSource = "tool" | "prose";
/** The only reasons to put a question before the owner; anything else the manager decides itself (docs/plans/foundation.md, D). */
export const ASK_REASONS = ["money", "cannot-undo", "only-you-know", "your-taste"] as const;
export type AskReason = (typeof ASK_REASONS)[number];
/** `answered` = by the owner; `closed` = went away without his answer (`why` says how). */
export type QuestionState = "open" | "answered" | "closed";

/** One row of `owner_questions`; times are epoch milliseconds. */
export interface OwnerQuestion {
  id: number;
  managerId: string;
  project: string;
  taskId: number | null;
  text: string;
  recommend: string | null;
  options: string[];
  /** One stored picture per option; empty = none. */
  pictures: string[];
  /** The dashboard page it is about, as its address after the host's check; null or absent = none. */
  place?: string | null;
  source: QuestionSource;
  askedAt: number;
  /** Messages he wrote since that did not answer it. */
  passed: number;
  state: QuestionState;
  answer: string | null;
  by: string | null;
  closedAt: number | null;
  why: string | null;
  deliveryUuid: string | null;
  deliveredAt: number | null;
  /** The manager has the answer (`deliveredAt` is set). */
  delivered: boolean;
}

/** `HostVerbs` extends this. `by` = `owner:<deviceId|loopback>` or `telegram:<id>`. */
export interface NeedsVerbs {
  "needs.list": { args: Record<string, never>; result: NeedsView };
  /** `null` ends a snooze. */
  "needs.snooze": { args: { keys: string[]; until: "tonight" | "tomorrow" | "dismiss" | null; by: string }; result: { until: number | null } };
  /** Asks the item's manager, or the chat `to`, about it. The answer comes with `needs.list`. */
  "needs.ask": { args: { key: string; text: string; to?: string; by: string }; result: { ask: NeedAsk } };
  /** `existing`: a near-duplicate was open already and is returned instead. `because` and `tried` are checked, not stored. */
  "questions.ask": { args: { managerId: string; question: string; because: AskReason; tried: string; recommend?: string; options?: string[]; pictures?: string[]; place?: string; taskId?: number }; result: { question: OwnerQuestion; existing: boolean } };
  "questions.list": { args: { managerId: string }; result: { items: OwnerQuestion[] } };
  /** The manager closes its own question with a reason; never stored as the owner's answer. */
  "questions.close": { args: { managerId: string; id: number; why: string }; result: { question: OwnerQuestion } };
  /** First answer wins: 409 "already answered". */
  "questions.answer": { args: { answers: { id: number; answer: string }[]; by: string }; result: { items: OwnerQuestion[] } };
  /** Reopens answers not sent to the manager yet; refused after that. */
  "questions.undo": { args: { ids: number[]; by: string }; result: { items: OwnerQuestion[] } };
  /** Closes finished requests (`ids`) or undoes a closed `batch`. */
  "tasks.finish": { args: { ids?: number[]; batch?: string; undo?: boolean; by: string }; result: { batch: string; tasks: Task[] } };
}

export const NEEDS_VERBS = [
  "needs.list", "needs.snooze", "needs.ask", "questions.ask", "questions.list", "questions.close", "questions.answer", "questions.undo", "tasks.finish",
] as const satisfies readonly (keyof NeedsVerbs)[];
