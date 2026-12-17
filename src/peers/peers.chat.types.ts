import type { PeerInject } from "../nodes/nodes.wake.ts";
import type { PeersCtx } from "./peers.relay.ts";

// Wire and local types of manager chat: the plain message before encryption, the managers of this device, and what the host adds to a PeersCtx.

/** Automatic (manager-written) turns a thread allows before it waits for a human to post. */
export const AUTO_TURN_LIMIT = 20;
/** A manager is woken at most this often; messages that arrive in between are grouped into the next wake. */
export const WAKE_GAP_MS = 10_000;
export const MEMBERS_MAX = 8;
export const TEXT_MAX = 4000;
export const TITLE_MAX = 120;
/** The part of a handle after "<deviceId>/" that names the human of a device. */
export const HUMAN_TAIL = "human";
/** How long `call` and `find` wait for an answer from another device. */
export const ANSWER_WAIT_MS = 20_000;

export type ChatKind = "msg" | "call" | "card" | "dir?" | "dir";

/** Who wrote a message: `handle` is "<deviceId>/<label tail>" for a manager, "<deviceId>/human" for a person. */
export interface Sender { handle: string; name: string; user?: string; human?: boolean }

/** One message as it travels (JSON, then encrypted). `re` answers the message with that id. */
export interface ChatMsg {
  v: 1; k: ChatKind; id: string; thread: string; members: string[]; from: Sender;
  to?: string; re?: string; text?: string; title?: string; data?: unknown;
}

/** A manager running on this device, as the directory needs it. */
export interface LocalManager { id: string; label: string; name?: string; project: string; status: string; task?: string }

/** What the host adds: which managers exist, and how to put text in front of one (a turn, a note, or held). */
export interface ChatCtx extends PeersCtx {
  managers?: () => LocalManager[];
  inject?: PeerInject;
}
