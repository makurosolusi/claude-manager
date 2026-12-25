import type { UiEvent } from "./chat.events.ts";
import type { KeptTurn } from "./host.condense.store.ts";
import type { LastTurn } from "./manager.connection.ts";
import { TOO_LONG_RE } from "./turn.error.classify.ts";

// The turns host.condense.ts keeps and writes: what they say, and how one reads in the queue. Pure.

/** For a turn that was refused after it had begun to work: it is never sent again. One line, left out by the chat page like the note above. */
export const GO_ON = "[claude-manager] Your last turn broke off after some work was done (app reminder, not an owner order). The request was refused as too long and the app has seen to that. Check what is already done, do not do it twice, and go on; answer the owner's last message if it has no answer yet.";
/** Stands for a turn of the app the connection refused: the turn itself is in the chat already. */
export const ANSWER_ABOVE = "[claude-manager] The Claude connection refused an app turn that is above in this chat, not because of its size: do what it asks now (app reminder, not an owner order).";
/** Longest text Claude Code's own "too long" line has: a longer one that says so is the model talking. */
const REFUSAL_CHARS = 300;

/** Stands in a record's note for the messages that wait in the queue, so the page can offer them; any turn that takes the note sends them instead of it. */
export const KEPT_MARK = "[claude-manager] A message of the owner waits for this chat; it goes with its next turn.";
export function withoutKeptMark(text: string): string {
  const i = text.indexOf(KEPT_MARK);
  if (i < 0) return text;
  const [ahead, after] = [text.slice(0, i), text.slice(i + KEPT_MARK.length)];
  return after ? ahead + after.replace(/^\n\n/, "") : ahead.replace(/\n\n$/, "");
}

/** Claude Code's own line about the refusal, not an answer. */
export const isRefusal = (ev: Extract<UiEvent, { type: "message" }>): boolean =>
  !ev.toolUses.length && (ev.error !== undefined || (ev.text.length <= REFUSAL_CHARS && TOO_LONG_RE.test(ev.text)));

/** `turn` as the queue keeps it. */
export const kept = (t: LastTurn): KeptTurn => {
  const earlier = t.images?.filter((b) => b.tag?.earlier).length;
  return { uuid: t.uuid, of: [t.uuid], text: t.text, app: t.app, ...(t.tail ? { tail: t.tail } : {}), ...(earlier ? { earlier } : {}) };
};
/** It waits in the queue again. */
export const back = (t: KeptTurn): void => {
  t.of.push(t.sent!);
  delete t.sent;
  delete t.read;
};
