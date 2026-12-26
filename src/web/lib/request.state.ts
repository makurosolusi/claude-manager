// How each request stands now, for the blocks of a report (T-1850): its live card, apart from the opener so only the label redraws.
import { createContext, useContext } from "react";
import type { RequestCard } from "../../board/request.card.types.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";
import type { Notice } from "@/components/requests.actions.tsx";
import type { About } from "./answer.topic.ts";
import type { Voice } from "./answer.voice.ts";

/** What was said after a decision under a report's block. */
export interface Said {
  notice: Notice;
  /** The card's row when it was said; while the card still reads so, `row` (read from the server since) is the newer one. */
  over: RequestRow;
  row?: RequestRow;
}

export interface RequestStates {
  cards: readonly RequestCard[];
  /** When the cards were last read, while they may be out of date. */
  unreadSince: number | undefined;
  /** Where decisions are written; absent for a viewer who may not write. */
  project?: string;
  /** By request id; outlives the row and the card it was said on. */
  said?: ReadonlyMap<number, Said>;
  say?: (id: number, next: (before: Said | undefined) => Said) => void;
}

/** Null: no live cards here, so no state is said. */
export const RequestStateContext = createContext<RequestStates | null>(null);
export const useRequestStates = (): RequestStates | null => useContext(RequestStateContext);

export const sameRead = (a: RequestRow, b: RequestRow): boolean => a.status === b.status && a.updatedAt === b.updatedAt;

/** The row to show: the card's, or the newer one read after a decision. */
export const shownRow = (card: RequestCard | undefined, said: Said | undefined): RequestRow | undefined =>
  !card ? said?.row : said?.row && sameRead(card.row, said.over) ? said.row : card.row;

/** Message id -> the requests its report is the newest one on. `about` lists the messages oldest first. */
export function newestReports(about: ReadonlyMap<string, About>, voices: ReadonlyMap<string, readonly Voice[]>): Map<string, number[]> {
  const newest = new Map<number, string>();
  for (const [message, { texts }] of about) {
    texts.forEach((parts, i) => {
      if (voices.get(message)?.[i] !== "report") return;
      for (const p of parts) if (p.topic) newest.set(p.topic.id, message);
    });
  }
  const out = new Map<string, number[]>();
  for (const [id, message] of newest) out.set(message, [...(out.get(message) ?? []), id]);
  return out;
}
