import { createContext } from "react";

// A voice note stands as a row above the message box, in the flow, so it covers nothing of the chat.

/** The element of that row; null where there is none, and the note then hangs over its button. */
export const NoteSlotContext = createContext<HTMLElement | null>(null);

/** The row's place. Empty, it takes no height. */
export const NoteSlot = ({ onElement }: { onElement: (element: HTMLElement | null) => void }) => <div ref={onElement} data-note-slot="" className="empty:hidden" />;
