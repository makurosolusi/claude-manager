import type { Estimates, NoteView, RethinkView } from "./rethink.types.ts";

/** Rule id of a start held because light work waits (light.first.ts). */
export const LIGHT_FIRST_RULE = "light.first";

/** What the hook asks before a worker is started, or before an ended one is sent back to work. */
export type RethinkCheckArgs = { managerId: string; role: string; brief: string; description: string } | { managerId: string; to: string; message: string };

/** `held`: do not start it, and tell the manager this; `rule`: the rule it is held by, when that is not the second look. `tell`: start it, and give the helper this. Neither: go on. */
export interface RethinkAnswer { held?: string; rule?: typeof LIGHT_FIRST_RULE; tell?: string }

export interface RethinkListItem extends RethinkView { taskId: number; title: string }

/** `by` = `manager:<id>` or `owner:cli`. `ref` in an answer is the request the task belongs to. */
export interface RethinkVerbs {
  /** Never fails for a bad or unknown input: nothing is held then. */
  "rethink.check": { args: RethinkCheckArgs; result: RethinkAnswer };
  "rethink.new": { args: { taskId: number }; result: { text: string } };
  "rethink.save": { args: { taskId: number; text: string; linksUnchecked: boolean; by: string }; result: { ref: string; note: NoteView } };
  "rethink.try": { args: { taskId: number; way: number; by: string }; result: { ref: string; note: NoteView } };
  "rethink.result": { args: { taskId: number; way: number; outcome: "worked" | "failed"; learned: string; by: string }; result: { ref: string; note: NoteView } };
  "rethink.skip": { args: { taskId: number; why: string; by: string }; result: { ref: string } };
  /** One request, or those with a note or a skip, the newest first. */
  "rethink.list": { args: { taskId?: number }; result: { items: RethinkListItem[]; record: Estimates } };
}

export const RETHINK_VERBS = ["rethink.check", "rethink.new", "rethink.save", "rethink.try", "rethink.result", "rethink.skip", "rethink.list"] as const satisfies readonly (keyof RethinkVerbs)[];
