// One request as the live card in the chat shows it (docs/plans/live-card.md).
import type { Proof } from "../proofs/proofs.types.ts";
import type { RequestRow } from "../tasks/requests.types.ts";

/** How many of the requests he wrote about last get a card. */
export const CARDS_MAX = 20;

export interface CardRun {
  who: string;
  step: string;
  since: number;
}

export interface RequestCard {
  row: RequestRow;
  /** The uuid of his first message on it in this chat. */
  anchor: string;
  /** Runs still open, oldest first, at most 3. */
  runs: CardRun[];
  /** All open runs. */
  running: number;
  /** The newest of the request or its steps. */
  proof?: Proof;
}
