// What the chat header and the sidebar call a chat whose own title says nothing. Display only: the stored title is not touched.
import type { Journey } from "../../board/journey.types.ts";
import { fallbackTitle, isGenericTitle } from "../../control/chat.title.fallback.ts";
import { stripTaskId } from "./task.title.ts";
import { orderJourneys } from "./workspace.journey.ts";
export { isGenericTitle };

interface Titled { name?: string; title?: string; titleRank?: number; cwd: string; createdAt: string }
/** The chat's own title is empty or generic. A name the owner gave always says enough. */
function saysNothing(chat: Titled): boolean {
  if (chat.name?.trim()) return false;
  const own = chat.title ?? "";
  return isGenericTitle(own) || own === fallbackTitle(chat.cwd, chat.createdAt);
}

/** The live request's title when the chat's own says nothing, else null (keep the chat's own). */
export const headTitle = (chat: Titled, journeys: readonly Journey[] | undefined): string | null =>
  saysNothing(chat) ? orderJourneys(journeys)[0]?.title.trim() || null : null;

/** A chat's title in the sidebar, where the requests are not loaded: `own`, or the step it is on when its own title says nothing. */
export const rowTitle = (chat: Titled & { board?: { step: string | null } }, own: string): string =>
  (saysNothing(chat) && chat.board?.step && stripTaskId(chat.board.step).trim()) || own;
