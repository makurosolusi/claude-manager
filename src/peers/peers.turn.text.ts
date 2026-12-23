import { APP_MARK } from "../policy/policy.orders.delivered.ts";

// How a message turn (peers.direct.ts) is told apart in a transcript, for what reads one back to a model. Kept light: no database.

export const MESSAGE_TURN_HEAD = `${APP_MARK} MESSAGE TURN, thread `;

interface Row { role: "user" | "assistant"; text: string }

/**
 * A filter for transcript rows, oldest first, that drops message turns whole: another device's words, and the answer that repeats them,
 * are not the owner's and must not become notes. The next turn's own row ends it. One filter per read.
 */
export function outsideMessageTurns(): (m: Row) => boolean {
  let inTurn = false;
  return (m) => {
    if (m.role === "user") inTurn = m.text.trimStart().startsWith(MESSAGE_TURN_HEAD);
    return !inTurn;
  };
}
