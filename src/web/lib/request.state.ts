// How each request stands now, for the blocks of a report (T-1850): its live card, apart from the opener so only the label redraws.
import { createContext, useContext } from "react";
import type { RequestCard } from "../../board/request.card.types.ts";

export interface RequestStates {
  cards: readonly RequestCard[];
  /** When the cards were last read, while they may be out of date. */
  unreadSince: number | undefined;
}

/** Null: no live cards here, so no state is said. */
export const RequestStateContext = createContext<RequestStates | null>(null);
export const useRequestStates = (): RequestStates | null => useContext(RequestStateContext);
