import { MARK_RE } from "../control/message.mark.ts";
import type { TurnParts, TurnTail } from "../managers/turn.parts.ts";
import { detectOrder } from "../policy/policy.orders.detect.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { revokeOrder } from "../policy/policy.orders.ts";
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
