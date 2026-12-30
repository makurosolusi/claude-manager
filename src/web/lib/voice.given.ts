import type { ServerFrame, VoiceFrame } from "../../server/managers.types.ts";
import type { QueuedClip } from "./voice.queue.ts";

// The spoken clips the dashboard server gave this page to read aloud (server/voice.relay.ts), and how far it is with each: the server keeps
// a clip until this page is done with it, so another page can go on when this one closes. A clip the owner asked for here (a preview, a
// voice test) is not in it. `talk`: a running conversation plays it, `tab`: the tab's own player.

type Road = "talk" | "tab";
type Given = Extract<ServerFrame, { type: "voice" }>;
const given = new Map<string, { ev: Given; road: Road | null; turn?: string; started: boolean }>();
/** Done lately: when the line dropped before the server heard so, it gives them again. */
const ended = new Set<string>();
const GIVEN_MAX = 4096; // the sentences of several long reports, waiting: one forgotten here is never reported as done
const DONE_TOLD = 128; // more than a minute of sentences
let send: (f: VoiceFrame) => unknown = () => undefined;

export function onClipState(fn: (f: VoiceFrame) => unknown): void { send = fn; }

/** The server gives a clip; false when this page has it or is done with it already: it only says again how far it is. */
export function takeClip(ev: Given): boolean {
  const id = ev.id;
  const had = given.get(id);
  if (had?.started) send({ type: "vclip", id, state: "start" });
  if (ended.has(id)) send({ type: "vclip", id, state: "end" });
  if (had || ended.has(id)) return false;
  given.set(id, { ev, road: null, started: false });
  if (given.size > GIVEN_MAX) given.delete(given.keys().next().value!);
  return true;
}

/** What this page is not done with; `road`: only what goes to that player, or to none yet. */
export const givenClips = (road?: Road): Given[] => [...given.values()].filter((g) => !road || !g.road || g.road === road).map((g) => g.ev);

/** The last ones it is done with. */
export const doneClips = (): string[] => [...ended].slice(-DONE_TOLD);

/** A player queued it. A newer turn drops what is left of the older ones in that player (ClipQueue), so this page is done with those; one that
 *  `follows` waits behind them. */
export function clipQueued(c: QueuedClip, road: Road): void {
  const g = given.get(c.id);
  if (!g) return;
  Object.assign(g, { road, turn: c.turn });
  if (c.turn === undefined || c.follows) return;
  for (const [id, o] of given) if (o.road === road && o.turn !== undefined && o.turn !== c.turn && !o.started) clipState(id, "end");
}

/** Whether a player queued it; nobody plays it otherwise. */
export const isQueued = (id: string): boolean => !!given.get(id)?.road;

/** It started, or this page is done with it: played, skipped or stopped. */
export function clipState(id: string, state: "start" | "end"): void {
  const g = given.get(id);
  if (!g || (state === "start" && g.started)) return;
  g.started = true;
  if (state === "end") {
    given.delete(id);
    ended.add(id);
    if (ended.size > GIVEN_MAX) ended.delete(ended.values().next().value!);
  }
  send({ type: "vclip", id, state });
}

/** The conversation drops all it holds. */
export function endTalkClips(): void {
  for (const [id, g] of given) if (g.road === "talk") clipState(id, "end");
}

/** The server gave them to another page, or the owner stopped the reply everywhere: nothing is left to report. */
export function forgetClips(): void { given.clear(); }

/** Test hook. */
export function resetGiven(): void { given.clear(); ended.clear(); send = () => undefined; }
