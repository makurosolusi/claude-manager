import { ApiWriteError } from "./api.write.ts";
import { couldnt } from "./error.copy.ts";
import type { MessageReview, ReviewAction } from "./messages.client.ts";
import type { PeersOverview } from "./peers.client.ts";
import { whyFailed } from "./workspace.files.ts";

// What the Inbox conversation says and does, apart from drawing it. Names and texts come from other devices.

export const MESSAGE_ONLY = "Message only";
export const MESSAGE_ONLY_HINT = "They can only talk. Nothing runs on your computer unless you say Yes.";
/** Sent to the friend after a No. */
export const NO_LINE = "The owner said no to this request.";
export const PAUSED_LINE = "Automatic replies paused after 20 messages. Write something to continue.";
export const PHONE_DECIDE_HINT = "Reviewing messages works on your computer. This phone can only look.";
export const HIDDEN_NOTE = "Hidden characters found. Each one is shown as its code, like ⟨U+202E⟩.";
export const failedLine = (manager: string): string => `${manager} couldn't reply. Write back yourself, or give it to ${manager}.`;

/** Characters that draw nothing or reorder the text around them; newline and tab are the only controls that stay. */
const INVISIBLE = /(?![\n\t])[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Zl}\p{Zp}⠀￹-￻]/gu;
/** A joiner or emoji-style selector inside an emoji is part of the picture, not something hidden. */
const IN_EMOJI = /(?<=\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}️]?)‍(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})️/gu;

/** `text` with every invisible or direction-changing character written out as ⟨U+XXXX⟩, so what is read is what is sent. */
export function revealHidden(text: string): { text: string; hidden: boolean } {
  const plain = text.replace(/\r\n/g, "\n");
  const emoji = new Set([...plain.matchAll(IN_EMOJI)].map((m) => m.index));
  let hidden = false;
  const out = plain.replace(INVISIBLE, (c, at: number) => {
    if (emoji.has(at)) return c;
    hidden = true;
    return `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
  });
  return { text: out, hidden };
}
export const shown = (text: string): string => revealHidden(text).text;

export interface ThreadManager { handle: string; name: string; status: string }
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** A manager by handle, as this device knows it (its own and its contacts'), or null. */
export function findManager(o: PeersOverview, handle: string): ThreadManager | null {
  const all = [o.me.projects, ...o.contacts.map((c) => c.projects)].flatMap((ps) => ps.flatMap((p) => p.managers));
  const m = all.find((x) => x.handle === handle);
  return m ? { handle, name: shown(m.call ? capital(m.call) : m.name ?? m.label), status: m.status } : null;
}

/** What happened to a friend's message, once nothing is left to decide; null while it can still be given to a manager. */
export function outcomeText(review: MessageReview, manager: string): string | null {
  switch (review.state) {
    case "forwarded":
    case "redirected": return `You said Yes. ${manager} has it.`;
    case "rejected": return "You said No.";
    case "expired": return "This request expired. Nothing ran.";
    case "limited": return "Held back: too many messages arrived at once.";
    default: return null;
  }
}

export interface DecideDeps {
  act: (action: ReviewAction, id: string, to?: string) => Promise<{ delivered: boolean }>;
  /** Sends the No line to the friend. */
  tellNo: () => Promise<unknown>;
}
export interface Decision { action: ReviewAction; id: string; to?: string; /** The friend asked and is told No. */ sayNo?: boolean; manager: string }
const VERB: Record<ReviewAction, string> = { forward: "say yes", redirect: "give it to that manager", reject: "say no", "reject-block": "block them" };

/** Runs one decision. Returns what the owner should read: null when all went as the card will show it. */
export async function decide(deps: DecideDeps, d: Decision): Promise<string | null> {
  let delivered: boolean;
  try {
    ({ delivered } = await deps.act(d.action, d.id, d.to));
  } catch (err) {
    const why = err instanceof ApiWriteError ? err.serverMessage : whyFailed(err);
    if (/already expired/.test(why)) return "This request already expired. Nothing ran.";
    if (/was already|decided meanwhile/.test(why)) return "This was already decided.";
    return couldnt(VERB[d.action], why);
  }
  if ((d.action === "forward" || d.action === "redirect") && !delivered) return `${d.manager} isn't running here, so nothing has started yet.`;
  if (d.action === "reject" && d.sayNo) {
    try {
      await deps.tellNo();
    } catch (err) {
      return couldnt("tell them you said no", whyFailed(err));
    }
  }
  return null;
}

/** Runs one job at a time: a second click while the first still runs does nothing. */
export function oneAtATime(): (job: () => Promise<void>) => Promise<void> {
  let busy = false;
  return async (job) => {
    if (busy) return;
    busy = true;
    try {
      await job();
    } finally {
      busy = false;
    }
  };
}
