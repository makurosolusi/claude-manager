// Opening a request's details window from its marker in the chat (T-1847).
import { createContext, useContext } from "react";
import type { Topic } from "../../board/board.types.ts";

export type RequestRef = Pick<Topic, "id" | "name"> & Partial<Pick<Topic, "hue">>;
/** `walk`: what Previous and Next go through, `request` among them; `from`: what gets the focus back on closing. */
export type OpenRequest = (request: RequestRef, walk?: readonly RequestRef[], from?: HTMLElement) => void;

/** The provider's function must never change: kept chat rows read it and are not to be drawn again. Null: markers are plain text. */
export const RequestOpenContext = createContext<OpenRequest | null>(null);
export const useOpenRequest = (): OpenRequest | null => useContext(RequestOpenContext);
