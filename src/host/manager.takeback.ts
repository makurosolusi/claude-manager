import { MARK_RE } from "../control/message.mark.ts";
import type { TurnParts, TurnTail } from "../managers/turn.parts.ts";
import { detectOrder } from "../policy/policy.orders.detect.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { revokeOrder } from "../policy/policy.orders.ts";
import type { ManagerRecord } from "./manager.record.ts";
import type { LiveChild } from "./manager.types.ts";
import { dropOwnerWords } from "./owner.words.ts";

// Taking back a message the manager has not read (E13). Claude Code's own answer is the only proof that it was not read
// (`ChatProcess.cancelMessage`): without a clear yes the message stays, and it is told as read.

/** Most messages remembered per child; an older one can no longer be taken back. */
const WAITS_MAX = 50;

/** Something of the app stands in front of the message in the same turn: taking the turn back would lose that too. */
const carries = (p: TurnParts | null | undefined): boolean => !!p && (!!p.brief || !!p.at);

/** Remembers a turn that waits behind a running one, when it is the owner's own words from his own channel and nothing else. Call before the turn counts as open. */
export function noteWaiting(live: LiveChild, uuid: string, text: string, app: boolean, parts: TurnParts | null, tail: TurnTail | undefined): void {
  if (!live.turnOpen || app || !tail?.his || carries(parts)) return;
  const waits = (live.waits ??= new Map());
  waits.set(uuid, text);
  if (waits.size > WAITS_MAX) waits.delete(waits.keys().next().value!);
}

/** Puts a message of his, as written to the chat, on the record until it is read (`dropRead`). Listing never sends anything. */
export function listWaiting(rec: ManagerRecord, uuid: string, text: string, images: number): void {
  rec.waiting = [...(rec.waiting ?? []).filter((w) => w.uuid !== uuid), { uuid, text, ...(images ? { images } : {}) }];
}

/**
 * Takes off the record's list what the child read or gave back. One that ended without reading it keeps it listed while it is in the
 * pending note (`rec.unread`). True when the list changed.
 */
export function dropRead(rec: ManagerRecord, live: LiveChild): boolean {
  if (!rec.waiting) return false;
  const held = new Set([...live.child.unreadTurns().map((t) => t.uuid), ...(rec.unread?.uuids ?? [])]);
  const left = rec.waiting.filter((w) => held.has(w.uuid));
  if (left.length === rec.waiting.length) return false;
  if (left.length) rec.waiting = left;
  else delete rec.waiting;
  return true;
}

/** The text of message `uuid` when it may be taken back, else null. A child taken over from the last host knows only what was not read yet. */
export function waitingText(live: LiveChild, uuid: string): string | null {
  const known = live.waits?.get(uuid);
  if (known !== undefined) return known;
  const text = live.turnOpen ? live.child.unechoedTurns().find((t) => t.uuid === uuid)?.text : undefined;
  return text === undefined || text.startsWith(APP_MARK) || MARK_RE.test(text) || carries(live.child.mapState.parts?.[uuid]) ? null : text;
}

/**
 * What a taken-back message had allowed goes with it: an order in it ends, and its words no longer count as his. Only ever takes
 * rights away: an earlier order for the same thing ends too, and a "don't" he took back stays in force until he says otherwise.
 */
export function withdrawWords(managerId: string, session: string, text: string): void {
  dropOwnerWords(managerId, text);
  const caps = detectOrder(text);
  if (caps.length) revokeOrder(session, caps);
}
