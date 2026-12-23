import { ApiWriteError } from "./api.write.ts";
import { couldnt } from "./error.copy.ts";
import { EXPIRY_DAYS_DEFAULT, managerChoices, saveSettings, type MessageReview, type MessageSettings, type ReviewAction, type ReviewItem, type SettingsPatch } from "./messages.client.ts";
import { clock, setPerms, type PeerContact, type PeerMessage, type PeersOverview, type PermsPatch } from "./peers.client.ts";
import { whyFailed } from "./workspace.files.ts";

// What the Inbox conversation says and does, apart from drawing it. Names and texts come from other devices.

export const PHONE_DECIDE_HINT = "This works on your computer for now. On this phone you can read and write.";
/** Machine messages in a row after which a conversation stops (server: peers.chat.types.ts AUTO_TURN_LIMIT). */
export const LOOP_STOP = 40;
export const HIDDEN_NOTE= "Hidden characters found. Each one is shown as its code, like ⟨U+202E⟩.";

/**
 * Why a message has not been read yet, and when it goes in (ms). `why`: "busy" | "loop" | "hour" | "day" | "stopped" | "off" |
 * "terminal" | "budget"; a word this version doesn't know reads like none, and an older server sends neither.
 */
export interface Pace { goesAt?: number; why?: string }
/** A waiting message with why it waits (server: peers.review.ts HeldWhy); an older server leaves it out. */
export interface WaitingItem extends ReviewItem { held?: "unable" | "limit" | null; /** When the hourly limit lets it in (ms). */ heldUntil?: number }

/** A request for work that waits for the owner: the only thing with Do it and No. */
export const asksWork = (r: Pick<ReviewItem, "state" | "ask"> | null | undefined): boolean => r?.state === "waiting" && !!r.ask;

/** The most a text may hold to count as seen without "Read it all": the pop-up cuts after three lines, the conversation shows it whole. */
const WHOLE = { card: { chars: 100, lines: 3 }, chat: { chars: 500, lines: 10 } } as const;
/** Markdown that can leave words out where it is drawn: HTML, link targets, a code block's first line, table cells. */
const MASKS = /<|\]\(|\]:|`{3}|\|/;
/** Whether the raw words must be opened before Do it: long, with a file, or drawn as markdown (`chat`) that can hide some of them. */
export function mustRead(text: string, file: unknown, place: keyof typeof WHOLE): boolean {
  const words = revealHidden(text);
  const { chars, lines } = WHOLE[place];
  return !!file || words.text.length > chars || words.text.split("\n").length > lines || (place === "chat" && (words.hidden || MASKS.test(text)));
}

/** The changes that put the message switches back to their default. No page shows the switches: only the command line changes them. */
export interface TurnOn { perms: PermsPatch; settings: SettingsPatch[] }
/** What to turn on so that these managers get and send messages again. */
export const managersBack = (s: MessageSettings | null, managers: readonly string[]): SettingsPatch[] =>
  managers.filter((h) => s?.managersOff.includes(h)).map((manager) => ({ manager, talk: true }));
/** What to turn on so that a contact's messages come through again; null when nothing is off. `managers`: the handles in the conversation. */
export function switchesOff(c: PeerContact | null, s: MessageSettings | null, managers: readonly string[] = []): TurnOn | null {
  if (!c || c.blocked || c.state === "pending") return null;
  const friend = c.trust !== "mine"; // the general switch and "direct" don't stop the owner's own computers
  const perms: PermsPatch = { ...(!c.perms.call && { call: true }), ...(friend && c.direct === false && { direct: true }) };
  const settings: SettingsPatch[] = [
    ...(friend && s?.talk === false ? [{ talk: true }] : []),
    ...(s?.devicesOff?.includes(c.deviceId) ? [{ device: c.deviceId, talk: true }] : []),
    ...managersBack(s, managers),
  ];
  return settings.length || Object.keys(perms).length ? { perms, settings } : null;
}
/** The owner's own computer whose messages go around the message turn. They still arrive, except one that already waits. */
export const ownNotDirect = (c: PeerContact | null): TurnOn | null =>
  c?.trust === "mine" && c.direct === false && !c.blocked && c.state === "active" ? { perms: { direct: true }, settings: [] } : null;

/** Writes the changes. `device`: whose grants `perms` are. */
export async function turnOn(device: string | null, on: TurnOn): Promise<void> {
  if (device && Object.keys(on.perms).length) await setPerms(device, on.perms);
  for (const patch of on.settings) await saveSettings(patch);
}

/** A stored value that is not the default, in one sentence, with the button that puts it back. */
export interface OffLine { text: string; label: string; device: string | null; on: TurnOn }

/** The line for one contact, or null when its messages come through. */
export function contactOff(c: PeerContact, s: MessageSettings | null): OffLine | null {
  const line = { label: "Turn on", device: c.deviceId };
  const off = switchesOff(c, s);
  if (off) return { ...line, text: `Messages from ${shown(c.name)} are off.`, on: off };
  const own = ownNotDirect(c);
  return own && { ...line, text: `Messages from ${shown(c.name)} don't go straight to your managers.`, on: own };
}

/** Every stored value that is not the default: the general ones first, then each contact and manager it is about. */
export function settingsOff(s: MessageSettings, o: PeersOverview): OffLine[] {
  const general = (text: string, patch: SettingsPatch, label = "Turn on"): OffLine => ({ text, label, device: null, on: { perms: {}, settings: [patch] } });
  const choices = managerChoices(o);
  // A contact's `direct` includes the general value, so with that one off it says nothing about the contact.
  const contacts = o.contacts.map((c) => contactOff(s.direct === false ? { ...c, direct: undefined } : c, { ...s, talk: true }));
  return [
    ...(s.talk ? [] : [general("Messages between your managers and friends are off.", { talk: true })]),
    ...(s.direct === false ? [general("Messages from other devices don't go straight to your managers.", { direct: true })] : []),
    ...(s.expiryDays === EXPIRY_DAYS_DEFAULT ? [] : [general(`A request waits ${s.expiryDays} day${s.expiryDays === 1 ? "" : "s"} for you, then it expires.`, { expiryDays: EXPIRY_DAYS_DEFAULT }, `Use ${EXPIRY_DAYS_DEFAULT} days`)]),
    ...contacts.filter((l) => l !== null),
    ...s.managersOff.map((h) => general(`Messages for ${shown(choices.find((m) => m.handle === h)?.label ?? h.slice(h.indexOf("/") + 1))} are off.`, { manager: h, talk: true })),
  ];
}

export interface LineFacts {
  /** The manager here, or null when it is gone; who it talks with; and the name of that one's device or person. */
  manager: string | null; other: string; device: string;
  stopAll: boolean; off: boolean; paused: boolean; now: number;
  /** The newest message from the other side nobody answered yet. */
  message: (Pick<PeerMessage, "review" | "desk" | "reads"> & Pace) | null;
  /** The same message in the waiting list. */
  item?: WaitingItem;
}
/** `go`: gives the message to the manager now; `resume` and `on`: turn a switch back on. */
export interface StateLine { text: string; tone?: "warning" | "danger"; live?: boolean; act?: { kind: "go" | "resume" | "on"; label: string } }

/** The one line under a conversation that says what is going on; null when nothing is worth a word. */
export function stateLine(f: LineFacts): StateLine | null {
  const m = f.message;
  const why = m?.why;
  const who = f.manager ?? "Your manager";
  if (f.stopAll || why === "stopped") return { text: "All messages are stopped.", tone: "warning", act: { kind: "resume", label: "Resume" } };
  if (f.off) return { text: `Messages from ${f.device} are off.`, tone: "warning", act: { kind: "on", label: "Turn on" } };
  // No switch is off, so the project is hidden or not shared with them: only the owner's ticks change that.
  if (why === "off") return { text: `Messages from ${f.device} don't reach ${who}. Check what ${f.device} can see in Inbox › People.`, tone: "warning" };
  // Only a message still undecided can be given to the manager.
  const open = m?.review?.state === "waiting" || m?.review?.state === "direct";
  const stopped = why === "loop" && m?.goesAt === undefined;
  if (stopped && open) return { text: `${who} and ${f.other} wrote ${LOOP_STOP} messages without you.`, tone: "warning", act: { kind: "go", label: "Let them go on" } };
  if (stopped || f.paused) return { text: `${who} and ${f.other} wrote ${LOOP_STOP} messages without you. Write something and they go on.`, tone: "warning" };
  if (!m || asksWork(m.review) || (m.review && !open)) return null;
  const at = m.goesAt ?? (f.item?.held === "limit" ? f.item.heldUntil : undefined);
  const time = at !== undefined && at > f.now ? clock(at) : null;
  if (why === "day") return { text: `${f.device}'s device wrote a lot today. The rest goes in ${time ? `at ${time}` : "later"}.`, ...(open && { act: { kind: "go", label: "Let it in now" } }) };
  if (time) return { text: `${who} takes the next messages at ${time}.` };
  if (why === "busy") return { text: `${who} is working. It reads this when it is done.` };
  if (why === "terminal") return { text: `${who} runs in a terminal, so an automatic reply went out.` };
  if (why === "budget") return { text: `${who} is paused by its budget. It reads this when it goes on.` };
  switch (m.desk) {
    case "running":
    case "manager-running": return { text: `${who} is reading…`, live: true };
    case "manager": return m.reads ? { text: `Read by ${who}.` } : null;
    case "failed": return { text: `${who} couldn't ${m.reads ? "read it" : "reply"}. Write back yourself.`, tone: "danger" };
    case "off": return { text: "No answer went out. Write back yourself." };
    case "replied":
    case "quiet": return null;
  }
  if (!m.review || !f.manager) return null;
  return { text: f.item?.held === "unable" ? `${who} can't read messages now. It tries again by itself.` : `${who} reads this when it is done.` };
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

/** How a request ended; null while it waits, and for a message that asked nothing. */
export function outcomeText(review: Pick<MessageReview, "state">, manager: string): string | null {
  switch (review.state) {
    case "forwarded":
    case "redirected": return `${manager} is on it.`;
    case "rejected": return "You said No.";
    case "expired": return "Expired. Nothing ran.";
    default: return null;
  }
}

export type Act = (action: ReviewAction, id: string, to?: string) => Promise<{ delivered: boolean }>;
export interface Decision { action: ReviewAction; id: string; to?: string; manager: string; /** A paired phone, which may not decide yet. */ phone: boolean }
const VERB: Record<ReviewAction, string> = { message: "let it in", forward: "say yes", redirect: "give it to that manager", reject: "say no", "reject-block": "block them" };

/** Runs one decision (the server tells the friend about a No). Returns what the owner should read: null when all went as the card will show it. */
export async function decide(act: Act, d: Decision): Promise<string | null> {
  if (d.phone) return PHONE_DECIDE_HINT;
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
