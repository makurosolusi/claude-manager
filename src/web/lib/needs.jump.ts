import type { NeedItem } from "../../needs/needs.types.ts";
import type { Place } from "../../server/matter.place.api.ts";
import { getJson } from "./api.client.ts";
import { askLocate, type LocateTarget } from "./chat.locate.ts";
import { isChatPath, parseHash } from "./hash.route.ts";

// "Open" on something that waits: it shows the approval's card in the chat, or the message that talked about it, also when another
// chat opens first. It never lands on a row only because it is the last one.

/** DOM id of the card that answers `key` ("approval:<id>", "policy:<id>") in a chat. */
export const needAnchor = (key: string): string => `need-${key}`;

const WAIT_MS = 8_000;
const STEP_MS = 150;
const FLASH_MS = 2_000;
/** How long an approval's card may take to be drawn before the message is asked for instead. */
const CARD_MS = 1_500;
/** A lookup without an answer this long counts as failed. */
const READ_MS = 10_000;
const CARD_KEY = /^(approval|policy):/;

type Jumpable = Pick<NeedItem, "keys" | "title" | "managerId" | "taskId" | "at" | "kind" | "review">;

/** The number of the newest press: an older one stops without a word. */
let latest = 0;

function cardOf(item: Jumpable): HTMLElement | null {
  for (const key of item.keys) {
    const card = document.getElementById(needAnchor(key));
    if (card) return card;
  }
  return null;
}

/** True when the page shows this chat now, not a view over it. */
export const chatIsOpen = (hash: string, chat: string | null): boolean => {
  const { path, params } = parseHash(hash);
  return isChatPath(path) && !!chat && params.get("chat") === chat && !params.has("view");
};

/** Asks where it was talked about, and lets the chat bring that message up, or say that it cannot. */
async function goToMessage(item: Jumpable & { managerId: string }, mine: number): Promise<void> {
  const done = item.kind === "finished" || item.review;
  let target: LocateTarget;
  try {
    const found = await getJson<Place | null>(`/api/managers/${encodeURIComponent(item.managerId)}/place`,
      { at: item.at, words: item.title, ...(item.taskId !== null && { task: item.taskId }), ...(done && { done: 1 }) }, AbortSignal.timeout(READ_MS));
    target = found ? { kind: "msg", ...found } : { kind: "none", why: "missing" };
  } catch (e) {
    console.warn(`look up where ${item.keys[0]} was talked about in chat ${item.managerId}: ${(e as Error).message}`);
    target = { kind: "none", why: "failed" };
  }
  if (mine === latest && chatIsOpen(location.hash, item.managerId)) askLocate(target);
}

/** Shows `item` in its chat: at once in the open one, else as soon as the chat it opens is there. */
export function jumpToNeed(item: Jumpable): void {
  const mine = ++latest;
  const { managerId } = item;
  if (managerId === null) return;
  const until = Date.now() + WAIT_MS;
  let cardUntil: number | undefined;
  const look = () => {
    if (mine !== latest) return;
    if (chatIsOpen(location.hash, managerId)) {
      const card = cardOf(item);
      if (card) return show(card);
      cardUntil ??= Date.now() + (item.keys.some((k) => CARD_KEY.test(k)) ? CARD_MS : 0);
      if (Date.now() >= cardUntil) return void goToMessage({ ...item, managerId }, mine);
    } else if (Date.now() >= until) return;
    setTimeout(look, STEP_MS);
  };
  if (chatIsOpen(location.hash, managerId)) look();
  else setTimeout(look, STEP_MS);
}

function show(el: HTMLElement): void {
  el.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  // A moment later: a drawer that steps aside gives the focus back to its button first.
  if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
  setTimeout(() => el.focus({ preventScroll: true }), STEP_MS);
  el.classList.add("ring-2", "ring-ring");
  setTimeout(() => el.classList.remove("ring-2", "ring-ring"), FLASH_MS);
}
