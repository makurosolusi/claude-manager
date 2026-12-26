import type { NeedItem } from "../../needs/needs.types.ts";
import { isChatPath, parseHash } from "./hash.route.ts";

// "Open" on something that waits: it scrolls to the question or the approval in the chat, also when another chat opens first.

/** DOM id of the card that answers `key` ("approval:<id>", "policy:<id>") in a chat. */
export const needAnchor = (key: string): string => `need-${key}`;

/** The messages of the open chat. */
const ROWS = '[data-select-source="chat"] > li';
const WAIT_MS = 8_000;
const STEP_MS = 150;
const FLASH_MS = 2_000;
/** Enough of a question to know it by; a reply may word the end differently. */
const MATCH_CHARS = 60;
const plain = (s: string) => s.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

type Jumpable = Pick<NeedItem, "keys" | "title" | "managerId">;

/** A row's words without those of a request card: it repeats the question, but is not where it is answered. */
const rowText = (li: HTMLElement): string =>
  [...li.querySelectorAll("[data-request-card]")].reduce((text, card) => text.replace(card.textContent ?? "", " "), li.textContent ?? "");

/** The card of an approval, or the last message that holds the question's words. */
function find(item: Jumpable): HTMLElement | null {
  for (const key of item.keys) {
    const card = document.getElementById(needAnchor(key));
    if (card) return card;
  }
  const words = plain(item.title).slice(0, MATCH_CHARS);
  return [...document.querySelectorAll<HTMLElement>(ROWS)].findLast((li) => plain(rowText(li)).includes(words)) ?? null;
}

/** True when the page shows this chat now, not a view over it. */
export const chatIsOpen = (hash: string, chat: string | null): boolean => {
  const { path, params } = parseHash(hash);
  return isChatPath(path) && !!chat && params.get("chat") === chat && !params.has("view");
};

/**
 * Shows `item` in its chat: at once in the open one, else as soon as the chat it opens has it. A question that was asked in other words
 * shows the last answer of the open chat; another chat opens there by itself.
 */
export function jumpToNeed(item: Jumpable): void {
  if (chatIsOpen(location.hash, item.managerId)) return show(find(item) ?? [...document.querySelectorAll<HTMLElement>(ROWS)].at(-1) ?? null);
  const until = Date.now() + WAIT_MS;
  const look = () => {
    const el = chatIsOpen(location.hash, item.managerId) ? find(item) : null;
    if (el) show(el);
    else if (Date.now() < until) setTimeout(look, STEP_MS);
  };
  setTimeout(look, STEP_MS);
}

function show(el: HTMLElement | null): void {
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  // A moment later: a drawer that steps aside gives the focus back to its button first.
  if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
  setTimeout(() => el.focus({ preventScroll: true }), STEP_MS);
  el.classList.add("ring-2", "ring-ring");
  setTimeout(() => el.classList.remove("ring-2", "ring-ring"), FLASH_MS);
}
