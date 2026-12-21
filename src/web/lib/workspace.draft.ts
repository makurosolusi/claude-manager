import type { DraftImage } from "./chat.draft.ts";

/**
 * The new-chat draft across an Open folder. Open folder replaces the new-chat screen with a loading state until the folder is known,
 * then mounts a new one for it: the text typed just before travels with it. This carry is only the Open-folder handoff; each
 * project's new-chat box also keeps its own saved draft (chat.draft.ts), so a draft is never carried into a different folder.
 */
export class DraftCarry {
  private draft = "";
  private carried: string | undefined;

  /** The new-chat box's text changed. */
  typed(text: string): void { this.draft = text; }

  /** The new-chat screen unmounted: its draft is abandoned, unless an Open folder already took it. */
  left(): void { this.draft = ""; }

  /** Called on every render with whether an Open folder is pending: returns the text the next new-chat screen starts with. */
  carry(openPending: boolean): string | undefined {
    if (openPending && this.carried === undefined) this.carried = this.draft;
    return this.carried || undefined;
  }

  /** The opened folder's screen took the text: later screens start empty. */
  settled(): void { this.carried = undefined; }
}

/** An unsent message handed to a chat that opens next (Open on the "already running" confirm): its text and staged images. */
export interface HandedDraft { text: string; images: DraftImage[] }
const handed = new Map<string, HandedDraft>();

/** Keeps `draft` for chat `chatId` until that chat's screen takes it. */
export const handDraft = (chatId: string, draft: HandedDraft): void => void handed.set(chatId, draft);

/** The draft handed to `chatId`, once: a second call returns undefined. */
export function takeDraft(chatId: string): HandedDraft | undefined {
  const d = handed.get(chatId);
  handed.delete(chatId);
  return d;
}
