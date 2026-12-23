// The message of a chat that could not be sent because the service that runs Claude was off (E14). Its words stay in the message box
// (chat.draft.ts keeps them); this only remembers, in this browser, that he pressed Send and under which id, so one more press sends it
// once: the host answers a second send of one id without a second turn.
import { useState } from "react";

export interface Unsent { uuid: string; text: string }
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const keyOf = (chat: string): string => `cm.unsent.${chat}`;
const store = (s?: Store): Store | null => { try { return s ?? localStorage; } catch { return null; } };

export function loadUnsent(chat: string, s?: Store): Unsent | null {
  try {
    const v = JSON.parse(store(s)?.getItem(keyOf(chat)) ?? "null") as Partial<Unsent> | null;
    return typeof v?.uuid === "string" && typeof v.text === "string" ? { uuid: v.uuid, text: v.text } : null;
  } catch { return null; /* a corrupt entry reads as none */ }
}

export function saveUnsent(chat: string, v: Unsent | null, s?: Store): void {
  try {
    if (v) store(s)?.setItem(keyOf(chat), JSON.stringify(v));
    else store(s)?.removeItem(keyOf(chat));
  } catch { /* storage unavailable: the mark is gone after a reload, the words are not */ }
}

/** The id to send `text` under: the first one while the words are the same, so a send that did arrive is never doubled. */
export const uuidFor = (v: Unsent | null, text: string): string | undefined => (v?.text === text ? v.uuid : undefined);

/** The mark of one chat; mount it per chat (the page keys a chat by its id). */
export function useUnsent(chat: string): [Unsent | null, (v: Unsent | null) => void] {
  const [unsent, set] = useState(() => loadUnsent(chat));
  return [unsent, (v) => { saveUnsent(chat, v); set(v); }];
}
