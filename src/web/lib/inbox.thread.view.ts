import { ApiWriteError } from "./api.write.ts";
import { couldnt } from "./error.copy.ts";
import type { MessageReview, ReviewAction, ReviewItem } from "./messages.client.ts";
import type { PeersOverview } from "./peers.client.ts";
import { timeLabel } from "./telegram.history.client.ts";
import { whyFailed } from "./workspace.files.ts";

// What the Inbox conversation says and does, apart from drawing it. Names and texts come from other devices.

export const MESSAGE_ONLY = "Message only";
export const MESSAGE_ONLY_HINT = "They can only talk. Nothing runs on your computer unless you say Yes.";
export const DIRECT_HINT = "On: the manager reads and answers their messages itself (Central only reads them), but starts no work. Off: their messages wait for you.";
export const SEND_HINT = "It can answer, but it starts no work.";
/** The same for Central, which reads messages and does not answer them. */
export const READ_HINT = "It only reads it: no answer, no work.";
export const sentLine = (manager: string): string => `Sent to ${manager} as a message.`;
export const readingLine = (manager: string): string => `${manager} is reading it…`;
export const readLine = (manager: string): string => `Read by ${manager}.`;
export const PAUSED_LINE = "Automatic replies paused after 20 messages. Write something to continue.";
export const PHONE_DECIDE_HINT = "Reviewing messages works on your computer. This phone can only look.";
export const HIDDEN_NOTE = "Hidden characters found. Each one is shown as its code, like ⟨U+202E⟩.";
export const failedLine = (manager: string, reads = false): string => `${manager} couldn't ${reads ? "read it" : "reply"}. Write back yourself, or send it to ${manager}.`;
export const offLine = (manager: string): string => `Automatic replies are off here. Write back yourself, or send it to ${manager}.`;

/** A waiting message with why it waits although messages go straight to the manager (server: peers.review.ts HeldWhy); an older server leaves it out. */
export interface WaitingItem extends ReviewItem { held?: "unable" | "limit" | null; /** When the hourly limit lets it in (ms). */ heldUntil?: number }
/** It goes to the manager by itself once the hour is over: nothing for the owner to do. */
export const goesByItself = (i: WaitingItem): boolean => i.state === "waiting" && i.held === "limit";
const clock = (ms = Date.now()): string => timeLabel(new Date(ms).toISOString());
export const laterLine = (manager: string, until?: number): string => `Goes to ${manager} at ${clock(until)}.`;

/** Why messages of this conversation wait although the switch is on, what needs the owner first; null when only requests wait, or nothing. */
export function waitsLine(items: readonly WaitingItem[], manager: string): string | null {
  const plain = items.filter((i) => i.state === "waiting" && !i.ask);
  const it = plain.find((i) => !goesByItself(i)) ?? plain[0];
  if (!it) return null;
  switch (it.held) {
    case "unable": return `${manager} can't take messages now, so this waits for you.`;
    case "limit": return `Hourly limit reached. The rest goes to ${manager} at ${clock(it.heldUntil)}.`;
    default: return "A message here waits for you.";
  }
}

/** How far one of the owner's messages got (server: peers.receipts.ts deliveryOf). */
export interface DeliveryView { state: "queued" | "sent" | "delivered" | "review" | "read" | "declined" | "failed"; retry?: number; needsNewer?: boolean; reason?: string }
/** A message still only "sent" after this long, to a device that never sent a receipt, gets the version hint. */
export const RECEIPT_HINT_AFTER_MS = 60_000;
export const NEEDS_NEWER = "Needs 3.28+ on their side";
/** Messages one page of the thread view holds (server: peers.api.ts THREAD_PAGE); "Load older" asks for one more page. */
export const THREAD_PAGE = 100;

/** The tick line of one of the owner's messages. A friend's message in review says so, never "delivered". */
export function tickText(d: DeliveryView, age: number): string {
  switch (d.state) {
    case "queued": return d.retry ? `Waiting to send (retry ${d.retry})` : "Waiting to send";
    case "sent": return d.needsNewer && age > RECEIPT_HINT_AFTER_MS ? `✓ sent · ${NEEDS_NEWER}` : "✓ sent";
    case "delivered": return "✓✓ delivered";
    case "review": return "In review";
    case "read": return "Read";
    case "declined": return "Declined";
    case "failed": return d.reason ? `Not delivered: ${d.reason}` : "Not delivered";
  }
}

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

export type Act = (action: ReviewAction, id: string, to?: string) => Promise<{ delivered: boolean }>;
export interface Decision { action: ReviewAction; id: string; to?: string; manager: string }
const VERB: Record<ReviewAction, string> = { message: "send it", forward: "say yes", redirect: "give it to that manager", reject: "say no", "reject-block": "block them" };

/** Runs one decision (the server tells the friend about a No). Returns what the owner should read: null when all went as the card will show it. */
export async function decide(act: Act, d: Decision): Promise<string | null> {
  let delivered: boolean;
  try {
    ({ delivered } = await act(d.action, d.id, d.to));
  } catch (err) {
    const why = err instanceof ApiWriteError ? err.serverMessage : whyFailed(err);
    if (/already expired/.test(why)) return "This request already expired. Nothing ran.";
    if (/was already|decided meanwhile/.test(why)) return "This was already decided.";
    return couldnt(VERB[d.action], why);
  }
  if (d.action === "message" && !delivered) return `${d.manager} isn't running here, so it has not read the message yet.`;
  if ((d.action === "forward" || d.action === "redirect") && !delivered) return `${d.manager} isn't running here, so nothing has started yet.`;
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
