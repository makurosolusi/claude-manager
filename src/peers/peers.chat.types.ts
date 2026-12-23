import type { MessageOutcome, MessageTurn } from "../host/manager.message.ts";
import type { PeerInject } from "../nodes/nodes.wake.ts";
import type { PeopleInbox } from "../people/people.host.ts";
import type { PeersCtx } from "./peers.relay.ts";

// Wire and local types of manager chat: the plain message before encryption, the managers of this device, and what the host adds to a PeersCtx.

// The pace of messages (T-1029, peers.pace.ts), all its numbers. A person must never meet one of them: nobody types 30 messages in an hour
// that each need a turn of their own. Two machines answering each other do, so a conversation without a person slows down after 20 and stops
// at 40. The hourly and daily numbers are the cost brake behind that, because a device can claim that a person writes: a turn costs about
// $0.05, or $0.53 with a cold cache, so a device costs at most about $53 a day (ten turns an hour allowed 240 turns, $127).
/** Machine messages in a row a conversation has for free; after that it gets one turn per LOOP_GAP_MS. */
export const AUTO_TURN_SLOW = 20;
export const LOOP_GAP_MS = 15 * 60_000;
/** Machine messages in a row after which a conversation stops until a person writes. */
export const AUTO_TURN_LIMIT = 40;
/** Turns one device may cause in an hour; after that one per HOUR_GAP_MS. */
export const HOUR_TURNS = 30;
export const HOUR_GAP_MS = 5 * 60_000;
/** Turns one device may cause in 24 hours; the rest goes in later. */
export const DAY_TURNS = 100;
/** Turns a device has left today, at least, once the owner writes to it or lets it go on: he never writes into a dead conversation, and each time costs at most this many. */
export const OWNER_TURNS = 20;
/** Messages of one device that are queued for a manager or the desk at once; the rest waits outside the queue, so a flood is not looked at every round. */
export const OPEN_WORK_MAX = 50;
/** Messages one device may send in an hour, unless its contact has its own number; the relay takes no more either. The rest goes in later. */
export const REVIEW_RATE_PER_HOUR = 300;
/** Conversations one other device may start in an hour (the rest goes in later), and one manager of this device. */
export const NEW_THREADS_PER_HOUR = 60;
export const LOCAL_THREADS_PER_HOUR = 5;
export const RATE_WINDOW_MS = 3_600_000;
/** A machine's text that is among its last messages in the conversation, this many back, makes no turn. */
export const REPEAT_LOOK_BACK = 3;
/** A message that nothing holds back and that is still queued after this long waits for a busy manager. */
export const BUSY_AFTER_MS = 5000;

/** A manager is woken at most this often; messages that arrive in between are grouped into the next wake. */
export const WAKE_GAP_MS = 10_000;
export const MEMBERS_MAX = 8;
export const TEXT_MAX = 4000;
export const TITLE_MAX = 120;
/** The part of a handle after "<deviceId>/" that names the human of a device. */
export const HUMAN_TAIL = "human";
/** How long `call` and `find` wait for an answer from another device. */
export const ANSWER_WAIT_MS = 20_000;

/** A thread (and message) id: what `newId` makes. Nothing else is accepted from a peer or typed by a caller. */
export const THREAD_RE = /^[0-9A-Z]{16}$/;
export const isThreadId = (s: unknown): s is string => typeof s === "string" && THREAD_RE.test(s);
/** Largest incoming message (ciphertext in base64, then plaintext) taken in; the relay's own cap is the same 64 KiB. */
export const INCOMING_MAX = 64 * 1024;
/** The relay's cap on one message: nonce plus ciphertext, both base64 (feedback-server peers.config.ts messageMaxBytes). */
export const RELAY_MESSAGE_MAX = 64 * 1024;
const NONCE_B64 = 16;
const GCM_TAG_BYTES = 16;
/** How many bytes the relay counts for `plaintext` once sealed (peers.crypto.ts seal): base64 nonce plus base64 of the text and its tag. */
export const sealedSize = (plaintext: string): number => NONCE_B64 + Math.ceil((new TextEncoder().encode(plaintext).length + GCM_TAG_BYTES) / 3) * 4;
/** Message bodies and finished work are dropped after this long (message ids stay, so an old envelope is still seen as a replay). */
export const KEEP_MS = 90 * 24 * 3_600_000;

/** "rcpt" carries delivery receipts (peers.receipts.ts); a device older than 3.28 stores and ignores it. */
export type ChatKind = "msg" | "call" | "card" | "dir?" | "dir" | "rcpt";

/** Who wrote a message: `handle` is "<deviceId>/<label tail>" for a manager, "<deviceId>/human" for a person. */
export interface Sender { handle: string; name: string; user?: string; human?: boolean }

/** One message as it travels (JSON, then encrypted). `re` answers the message with that id. */
export interface ChatMsg {
  v: 1; k: ChatKind; id: string; thread: string; members: string[]; from: Sender;
  to?: string; re?: string; text?: string; title?: string; data?: unknown;
}

/** The reply desk wrote this message (`data.auto`), not a manager or a person: no desk answers it and it wakes nobody. A sender can only claim it to its own loss. */
export const isAuto = (m: Pick<ChatMsg, "data">): boolean => (m.data as { auto?: unknown } | null | undefined)?.auto === true;

/** A manager running on this device, as the directory needs it. */
export interface LocalManager { id: string; label: string; name?: string; call?: string; aliases?: string[]; animal?: string; project: string; status: string; task?: string; /** T-854: the owner's Central agent, never in a friend's directory; it reads other devices' messages and does not answer them. */ central?: true; /** It can't take a message turn as it is now: in a terminal, exited, or unattended. Never in a directory. */ shut?: true }

/** What the host adds: which managers exist, and how to put text in front of one (a turn, a note, or held). */
export interface ChatCtx extends PeersCtx {
  managers?: () => LocalManager[];
  inject?: PeerInject;
  /** True while a manager is paused by its budget: the reply desk then writes nothing for it. */
  paused?: (id: string) => boolean;
  /** Gives a manager another device's message as a turn in which it can only answer (host/manager.message.ts). Unset: the reply desk answers. */
  message?: (id: string, m: MessageTurn, started: () => void) => Promise<MessageOutcome>;
  /** True while such a turn runs. */
  messaging?: (id: string) => boolean;
  /** The private chat between people (src/people): takes its envelopes out of this inbox before anything here opens or stores them. */
  people?: PeopleInbox;
}

/** The manager wrote this in a message turn (`data.talk`): it wakes no other manager on this device, since another device's words led to it. */
export const isTalk = (m: Pick<ChatMsg, "data">): boolean => (m.data as { talk?: unknown } | null | undefined)?.talk === true;
