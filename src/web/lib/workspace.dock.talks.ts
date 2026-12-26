import type { Conversation } from "./inbox.conversations.ts";
import { LIST_SAY, TALK_SAY } from "./inbox.words.ts";
import { filterRows, needsYou, rowName, sortRows } from "./inbox.view.ts";
import type { PeerPerson, PeersOverview } from "./peers.client.ts";
import { reachRows, type Reach } from "./workspace.dock.reach.ts";

// The People card's two parts, and how a talk between managers reads there: pure, so the card only draws them.

/** How long a talk between managers stays on the card after its newest message. */
export const RECENT_TALK_MS = 24 * 3_600_000;
/** How many talks between managers the card lists before the rest goes behind one link. */
export const RECENT_TALKS = 3;

export function splitTalks(talks: readonly Conversation[]): { people: Conversation[]; between: Conversation[] } {
  const between = filterRows(talks, "managers");
  return { people: talks.filter((c) => !between.includes(c)), between };
}

/** What the card lists: every talk that needs the owner, then the newest of the last day up to RECENT_TALKS; `older` counts the rest. */
export function recentBetween(between: readonly Conversation[], now: number): { listed: Conversation[]; older: number } {
  const current = sortRows(between.filter((c) => needsYou(c) || (c.lastAt !== null && now - c.lastAt < RECENT_TALK_MS)));
  const listed = current.slice(0, Math.max(RECENT_TALKS, current.filter(needsYou).length));
  return { listed, older: between.length - listed.length };
}

/** What only joins names in a title such as "Parrot + Owl". */
const JOINERS = /(?<!\p{L})(and|dan)(?!\p{L})|[^\p{L}\p{N}]/gu;

/** The thread's subject; null when it is empty or holds nothing but the names. */
function subjectOf(c: Conversation): string | null {
  const names = c.people.map((p) => p.name.toLowerCase()).sort((a, b) => b.length - a.length);
  const rest = names.reduce((s, name) => s.replaceAll(name, " "), c.title.toLowerCase()).replace(JOINERS, "");
  return rest ? c.title.trim() : null;
}

/** Where the talk is; null when the data only tells when the newest message came (nothing says a thread is finished). */
function stateOf(c: Conversation): string | null {
  const t = TALK_SAY();
  if (c.waiting > 0) return t.waits;
  if (c.paused) return needsYou(c) ? t.goOn : t.stopped;
  if (needsYou(c)) return t.notAnswered;
  return c.desk === "running" || c.desk === "manager-running" || c.why === "busy" ? t.going : null;
}

/** A name as the card shows it. */
export type PlaceName = (person: PeerPerson) => string;

/** What follows the name of a manager the Managers part does not have. */
export const goneMark = () => ` (${TALK_SAY().gone})`;

/** Names as the Managers part writes them; `own`: this computer's rows, all read. The owner and a terminal are no managers. */
export function placeNames(peers: PeersOverview, own: readonly Reach[], now: number): PlaceName {
  const others = reachRows(peers, now);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return (p) => {
    if (p.name === "You" || p.name === p.device) return p.name;
    const rows = same(p.device, peers.me.name) ? own : others.filter((r) => same(r.choice.head.device, p.device));
    const found = p.project === null ? undefined : rows.find((r) => same(r.choice.name, p.name));
    if (found) return found.choice.name;
    // A device whose managers have not arrived yet: nothing can be said about them.
    return rows.some((r) => r.choice.waiting) ? p.name : `${p.name}${goneMark()}`;
  };
}

/** `names`: for the second line; null when the title already holds them. `place`: absent while the managers are not read. */
export function betweenRow(c: Conversation, place: PlaceName = (p) => p.name): { title: string; names: string | null; state: string | null } {
  const names = c.people.map(place);
  const subject = subjectOf(c);
  const joined = names.length ? LIST_SAY().names(names) : null;
  return { title: subject ?? (joined ? TALK_SAY().between(names.length, joined) : rowName(c)), names: subject ? joined : null, state: stateOf(c) };
}
