import type { Database } from "bun:sqlite";
import { hangingOf, type HangRow } from "../tasks/tasks.hanging.ts";
import { namedRow } from "../tasks/tasks.place.ts";
import { sizeWords } from "../tasks/tasks.size.ts";
import { taskRef, TASKS_TICK_MS } from "../tasks/tasks.types.ts";
import { HELD_MAX } from "./rethink.note.ts";

// Light work first (docs/plans/light-first-t2711.md): the start of a hard request waits while a light one of the same chat lies untouched.

/** Light requests the text lists; the rest is counted. */
const LISTED_MAX = 8;
/** Title lengths tried until the text fits. */
const TITLE_SIZES = [60, 40, 20];

export function lightFirstText(hard: HangRow, light: readonly HangRow[]): string {
  const more = light.length - LISTED_MAX;
  const text = (size: number): string => [
    `Not started yet: ${taskRef(hard.id)} is ${sizeWords(hard)}, and light work still waits for you:`,
    ...light.slice(0, LISTED_MAX).map((r) => `- ${namedRow(r, size)} (${sizeWords(r)})`),
    ...(more > 0 ? [`- and ${more} more (requests_pending lists them)`] : []),
    "Ways on:",
    `1. Start or finish each light one now. The hard one can run beside them on its own branch: start it again once a helper works on each (a start counts after about ${TASKS_TICK_MS / 1000} seconds).`,
    `2. Put one off: request_decide with its task number, act later, a date and a reason; the owner sees it.`,
    `3. Only he can move one on: owner_question with its task number.`,
  ].join("\n");
  return TITLE_SIZES.map(text).find((t) => t.length <= HELD_MAX) ?? text(TITLE_SIZES.at(-1)!); // the ways on are never cut
}

/**
 * Why a coder for the request `requestId` has to wait, or null: only a hard one that is not urgent waits, and only for light ones the
 * manager can go on with now. One whose open steps all wait for the owner or for a date is none of those.
 */
export function lightFirst(db: Database, managerId: string, requestId: number, now: number): string | null {
  const { rows } = hangingOf(db, { managerId, now });
  const hard = rows.find((r) => r.id === requestId);
  if (hard?.kind !== "request" || hard.size !== "hard" || hard.priority === 0) return null;
  const steps = Map.groupBy(rows.filter((r) => r.parentId !== null && r.turn !== "material"), (r) => r.parentId);
  const waits = (r: HangRow) => steps.get(r.id)?.every((s) => s.turn === "owner" || s.turn === "until") ?? false;
  const light = rows.filter((r) => r.kind === "request" && r.size === "light" && r.turn === "manager" && r.id !== requestId && !waits(r));
  return light.length ? lightFirstText(hard, light) : null;
}
