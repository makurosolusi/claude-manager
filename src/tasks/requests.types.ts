// The read side of "Your requests" (docs/plans/your-requests-build.md). Plain data, shared by the host and the page.

import type { AttachmentRef } from "../attachments/attachments.types.ts";
import type { Journey, JourneyEvent, JourneyState } from "../board/journey.types.ts";
import type { ProofList } from "../proofs/proofs.types.ts";
import type { RethinkView } from "../rethink/rethink.types.ts";
import type { TaskPriority, TaskStatus } from "./tasks.types.ts";
import type { Wish } from "./tasks.wishes.ts";

export type RequestState = JourneyState | "received" | "checking" | "cancelled" | "later" | "kept";
export type DecisionAct = "later" | "keep" | "continue" | "drop" | "reopen" | "accept";
export interface RequestDecision { act: DecisionAct; by: "owner"|"manager"|"host"; at: number; until?: number; why?: string }
/** How many of the requests he wrote about last stand first in the list; the host sends them however old they are. */
export const NEWEST_ROWS = 3;
export interface ProjectPlace { root: string; name: string } // root is masked by send()
/** The task parked on him that a request waits on, for "It's done" and "Not yet" on its row. */
export interface ParkedStep { id: number; status: TaskStatus }
/** How many pictures a row carries; `total` says how many there are. Refs only, never bytes. */
export const ROW_PICTURES = 6;
/** A picture of his on a request: its ref, the message it is on and its place in it. */
export type RequestPicture = AttachmentRef & { uuid: string; idx: number };
export interface RequestRow {
  /** His pictures on the request, oldest first, deleted and unreadable ones left out; absent without one and from an older host. */
  pictures?: { items: RequestPicture[]; total: number };
  /** Absent when it needs him for another reason, and from a host older than the page. */
  step?: ParkedStep
  key: string; // "T:12", or "M:34" when unfiled
  id: number|null; managerId: string|null; chatOpen: boolean;
  project?: string; // the task's project key; absent for an unfiled message and from an older host
  title: string;label: string|null; state: RequestState; status: TaskStatus|null;
  askedAt: number; updatedAt: number; closedAt: number|null;
  movedAt?: number; // at least askedAt: his message, a run, a status change or a decision; absent from an older host
  saidAt?: number; // his latest message on it, at least askedAt; absent from an older host
  priority?: TaskPriority; // filed only
  done: number; total: number; waiting: number; unverified: boolean;
  checked: boolean; // done, not unverified, and a run of it or of a step ended 'verified'
  last: JourneyEvent|null; decision?: RequestDecision; // stage 2
  result?: string|null; // closed only: one sentence, or a ResultCode (tasks.types.ts) the web words
  stopped?: { by: "owner"|"manager"|"host"; why?: string }; // cancelled only: who dropped it and why; absent from an older host
  next?: { who: "owner"|"manager"; what: string|null }; // open, filed, not held, not working: whose turn and for what
  /** In review with no manager left to check it: the owner's turn. */
  yourCheck?: true;
  place?: ProjectPlace; // the all-projects read only
  /** Open with two or more wishes: how many are done, dropped and moved ones left out; absent from an older host. */
  wishes?: { done: number; total: number };
  /** Its place among the requests of its chat that wait for the manager, when two or more do; absent from an older host. */
  queue?: { pos: number; of: number };
}
export interface TalkRow { id: number; managerId: string; at: number; text: string; /** The answer kept with a question; absent from an older host. */ answer?: string; /** His message in the chat, and whether that chat is still there; absent from an older host. */ uuid?: string; chatOpen?: boolean } // text: max 160 chars
export interface RequestDay { day: string; rows: RequestRow[]; talks: TalkRow[] } // YYYY-MM-DD in tz
export interface RequestsPage { days: RequestDay[]; next: string|null; openEarlier?: RequestRow[]; closed?: { done: number; cancelled: number }; /** With `q` only: the matches from `before` on. Absent from a host that ignored `q`. */ matched?: number; /** Open work of the projects that is no request: tasks without a parent, and documents and notes; absent from an older host. */ beside?: { tasks: number; material: number } } // openEarlier, closed, beside: first page only
/** One message of his on a request. `uuid` and `images` (as the chat shows them) are absent from an older host, `images` also without a picture. */
export interface RequestMessage { managerId: string; at: number; text: string; uuid?: string; images?: AttachmentRef[] }
export interface RequestDetail { journey: Journey; messages: RequestMessage[];decisions?: RequestDecision[]; /** How the manager thought it over again; absent without a note or a skip, and from an older host. */ rethink?: RethinkView; result?: string|null; /** What he wants from it, one line each; absent without any and from an older host. */ wishes?: Wish[]; /** The request as a list shows it; absent from an older host. */ row?: RequestRow; /** Pictures shared of it and its steps; absent from an older host, or when they could not be read. */ proofs?: ProofList }
