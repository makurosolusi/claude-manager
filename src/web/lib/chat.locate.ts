// Locate: scroll the chat to the message or tool call that showed an image, loading earlier pages of the transcript until it is there.
import { useCallback, useEffect, useRef, useState } from "react";
import { messageAnchor } from "@/components/approval.parts.tsx";
import { parseHash, withParams } from "./hash.route.ts";
import { jumpToTool } from "./shells.view.ts";

/** What showed the image: an owner's message (its uuid) or a tool call (its id). */
export interface LocateTarget { kind: "user" | "tool"; uuid: string }

/** Most earlier pages Locate loads before it gives up. */
export const LOCATE_MAX_PAGES = 20;
/** The text the chat shows when Locate gave up. */
export const NOT_FOUND_TEXT = "Could not find this image in the chat.";
const HIGHLIGHT_MS = 2000;
const LOCATE_RE = /^(user|tool):(.{1,200})$/;

/** `?locate=` value of a link that opens a chat at an image. */
export const locateParam = (t: LocateTarget): string => `${t.kind}:${t.uuid}`;
/** The target in a `?locate=` value, or null when it is not one. */
export function parseLocate(text: string | null | undefined): LocateTarget | null {
  const m = text ? LOCATE_RE.exec(text) : null;
  return m ? { kind: m[1] as LocateTarget["kind"], uuid: m[2]! } : null;
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Scrolls to an owner's message and flashes a ring on it; false when it is not on the page. */
function revealMessage(uuid: string): boolean {
  const row = document.getElementById(messageAnchor(uuid));
  if (!row) return false;
  row.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
  row.classList.add("ring-2", "ring-ring");
  setTimeout(() => row.classList.remove("ring-2", "ring-ring"), HIGHLIGHT_MS);
  return true;
}

/** Shows the target if the page has it. */
export const revealTarget = async (t: LocateTarget): Promise<boolean> => (t.kind === "tool" ? jumpToTool(t.uuid) : revealMessage(t.uuid));
const twoFrames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

export interface LocateDeps { reveal: (t: LocateTarget) => Promise<boolean>; settle: () => Promise<void> }

/**
 * Shows the target, loading one earlier page at a time (`loadEarlier` resolves true when a page came in) until it is on the page,
 * the start of the chat is reached, or LOCATE_MAX_PAGES pages were read. True when it was found.
 */
export async function locateImage(t: LocateTarget, loadEarlier: () => Promise<boolean>, d: LocateDeps = { reveal: revealTarget, settle: twoFrames }): Promise<boolean> {
  for (let page = 0; ; page++) {
    if (await d.reveal(t)) return true;
    if (page >= LOCATE_MAX_PAGES || !(await loadEarlier())) return false;
    // The page renders the new messages a frame or two after the state update.
    await d.settle();
  }
}

/** The `?locate=` of the page's link, removed from the address so a reload or Back does not jump again. */
function takeLocateParam(): LocateTarget | null {
  const route = parseHash(location.hash);
  const t = parseLocate(route.params.get("locate"));
  if (route.params.has("locate")) history.replaceState(history.state, "", withParams(route, { locate: undefined }));
  return t;
}

/**
 * Locate for one chat: `locate` runs it (the Files card's Show in chat), and a link's `?locate=` runs once `ready` (loaded, and
 * no earlier page loading). `note` says so when the image was not found.
 */
export function useChatLocate(loadEarlier: () => Promise<boolean>, ready: boolean) {
  const [note, setNote] = useState<string | null>(null);
  const load = useRef(loadEarlier);
  load.current = loadEarlier;
  const locate = useCallback((t: LocateTarget) => {
    setNote(null);
    locateImage(t, () => load.current()).then(
      (found) => { if (!found) setNote(NOT_FOUND_TEXT); },
      (e: unknown) => setNote(`${NOT_FOUND_TEXT} (${(e as Error).message})`),
    );
  }, []);
  const asked = useRef<LocateTarget | null | undefined>(undefined);
  useEffect(() => {
    if (asked.current === undefined) asked.current = takeLocateParam();
    if (!ready || !asked.current) return;
    const t = asked.current;
    asked.current = null;
    locate(t);
  }, [ready, locate]);
  return { locate, note, clearNote: () => setNote(null) };
}
