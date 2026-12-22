import { findManager, shown, type ThreadManager } from "./inbox.thread.view.ts";
import { fetchReview, type MessageReview, type ReviewItem } from "./messages.client.ts";
import type { PeerMessage } from "./peer.notice.ts";
import { fetchPeers, fetchThreads, type PeerThread, type PeersOverview } from "./peers.client.ts";

// What a pop-up card says beyond its frame. Read from the lists only: reading a thread itself would mark its messages read
// and tell the sender so, before the owner looked.

export interface CardDetails {
  /** Who wrote and from which device, safe to show. */
  name: string; device: string | null; animal: string | null;
  /** The message as stored; the frame's preview until it is known. */
  text: string;
  manager: ThreadManager | null;
  review: MessageReview | null;
  /** The manager already has it as a message. */
  handled: boolean;
  /** False for waiting messages with no conversation here: nothing to reply into. */
  hasThread: boolean;
}

export const frameDetails = (m: PeerMessage): CardDetails => ({
  name: shown(m.from), device: null, animal: null, text: m.preview, manager: null, review: null, handled: false, hasThread: true,
});

export function detailsOf(m: PeerMessage, d: { threads: readonly PeerThread[]; reviews: readonly ReviewItem[]; overview: PeersOverview | null }): CardDetails {
  const thread = d.threads.find((t) => t.id === m.threadId);
  const item = d.reviews.find((r) => `${r.fromDevice}:${r.msgId}` === m.id);
  const person = thread?.people?.[0];
  const last = thread?.last && !thread.last.mine ? thread.last.text : null;
  const handle = item ? item.toHandle ?? item.target : null;
  return {
    name: shown(person?.name ?? item?.name ?? m.from),
    device: person ? shown(person.device) : item?.name ? shown(item.name) : null,
    animal: person?.animal ?? null,
    text: item?.text ?? last ?? m.preview,
    manager: handle && d.overview ? findManager(d.overview, handle) : null,
    review: item ? { id: item.id, state: item.state, ask: item.ask ?? null, expiresAt: item.expiresAt } : null,
    handled: item?.desk === "manager" || item?.desk === "manager-running",
    hasThread: !!thread,
  };
}

/** Whether the card offers the Inbox card's yes, send and no. */
export const waitsForDecision = (m: PeerMessage, review: MessageReview | null): boolean =>
  review?.state === "waiting" || (review?.state === "direct" && m.kind === "unanswered");

/** A part that cannot be read leaves what the frame said; the card says nothing wrong, only less. */
export async function loadDetails(m: PeerMessage): Promise<CardDetails> {
  const warn = (what: string) => (err: unknown) => {
    console.warn(`messages: could not read ${what} for message ${m.id}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  };
  const [threads, waiting, direct, overview] = await Promise.all([
    fetchThreads().catch(warn("the conversations")),
    fetchReview("waiting").catch(warn("the waiting messages")),
    fetchReview("direct").catch(warn("the direct messages")),
    fetchPeers().catch(warn("the devices")),
  ]);
  return detailsOf(m, { threads: threads?.threads ?? [], reviews: [...(waiting?.items ?? []), ...(direct?.items ?? [])], overview });
}
