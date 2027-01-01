import { useCallback, useEffect, useRef, useState } from "react";
import { parseHash } from "./hash.route.ts";
import { getNeeds, refreshNeeds, useNeeds } from "./needs.store.ts";
import { onPassageAsked } from "./reading.follow.ts";

// On a phone the app opens on what waits for him (IMPROVE H1). It opens so when he starts it, or comes back after a while; a link to a chat,
// a short look elsewhere and anything he is doing on the page win.

/** Away for less than this he comes back to where he was. */
export const AWAY_MS = 5 * 60_000;
/** An answer that comes later than this would push away what he already reads. */
export const LATE_MS = 8_000;
const FIELD = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
const MESSAGE_BOX = "#workspace-composer";

/** The address he starts the app with, rather than a link to something in it. */
export function startsApp(hash: string): boolean {
  const { path, params } = parseHash(hash);
  return path === "/" || (path === "/workspace" && [...params.keys()].every((k) => k === "range"));
}

export interface FirstFacts { count: number; error: boolean; /** How long the answer took. */ tookMs: number; typing: boolean }
/** Whether the list goes in front of the page, once it is known what waits. */
export const showsFirst = (f: FirstFacts): boolean => f.count > 0 && !f.error && !f.typing && f.tookMs <= LATE_MS;

/** He writes: a field has the focus, or (on a return) his message box holds words he did not send. */
const typing = (back: boolean): boolean => !!document.activeElement?.matches(FIELD) || (back && !!document.querySelector<HTMLTextAreaElement>(MESSAGE_BOX)?.value.trim());

/** True until the first Workspace page of this page load has looked. */
let starting = typeof location !== "undefined" && startsApp(location.hash);

/** The list in front of the chat on a phone: `shown`, and the ways to open and close it. `chat`: the open chat; going to another closes the list. */
export function usePhoneFirst(phone: boolean, chat: string | undefined): { shown: boolean; toggle: () => void; close: () => void } {
  useNeeds(); // the store reads while this page shows
  const [shown, setShown] = useState(false);
  /** The look that runs now; anything he does ends it. */
  const look = useRef<object | null>(null);
  const isPhone = useRef(phone);
  isPhone.current = phone;
  const close = useCallback(() => { look.current = null; setShown(false); }, []);

  useEffect(() => {
    const start = (back: boolean) => {
      const mine = {}, from = Date.now();
      look.current = mine;
      void refreshNeeds().then(() => {
        if (look.current !== mine) return;
        look.current = null;
        const { count, error } = getNeeds();
        if (isPhone.current && showsFirst({ count, error: error !== null, tookMs: Date.now() - from, typing: typing(back) })) setShown(true);
      });
    };
    let left: number | null = null;
    const onVisible = () => {
      if (document.visibilityState === "hidden") left = Date.now();
      else if (left !== null && Date.now() - left >= AWAY_MS) start(true);
    };
    const onAct = () => { look.current = null; };
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("pointerdown", onAct, true);
    document.addEventListener("keydown", onAct, true);
    if (starting) start(false);
    starting = false;
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("pointerdown", onAct, true);
      document.removeEventListener("keydown", onAct, true);
    };
  }, []);

  useEffect(() => onPassageAsked(close), [close]); // he wants to see what is read: the chat comes to the front

  // From no chat to one is the page opening his last chat by itself; from one to another is him, or a link.
  const was = useRef(chat);
  useEffect(() => {
    if (was.current !== undefined && was.current !== chat) close();
    was.current = chat;
  }, [chat, close]);

  return { shown: phone && shown, toggle: useCallback(() => { look.current = null; setShown((s) => !s); }, []), close };
}
