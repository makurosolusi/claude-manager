import type { EarsEvent } from "../voice/voice.ears.types.ts";
import type { VoiceVerbs } from "../voice/voice.verbs.types.ts";
import type { Ws } from "./managers.hub.ts";
import type { EarsSign, ServerFrame } from "./managers.types.ts";
import { LEASE_ASK_MS, leaseEnd } from "./voice.lease.ts";
import type { createVoiceRelay, EarsSeat } from "./voice.relay.ts";
import type { VoiceEvent } from "./voice.turns.ts";

// The computer from which this screen is watched, as one more page of the voice relay (docs/plans/voice-at-the-viewer-t2806.md): it asks
// for the lease and says how far it is, like a page does, and the host plays the clips there (voice/voice.ears.ts). So the relay's rules
// stay as they are. What the relay says comes in the middle of its own step: it is heard a moment later.

/** The wish is repeated this often, and the relay looks again whether the screen is still watched. */
const WISH_EVERY_MS = 60_000;
/** A reply between two sentences is still being read this long without a word. */
const TURN_MS = 10_000;

type Args = VoiceVerbs["voice.ears"]["args"];
export interface EarsPageDeps {
  relay: () => Pick<ReturnType<typeof createVoiceRelay>, "join" | "leave" | "onFrame" | "again">;
  /** The host's `voice.ears`. */
  call: (a: Args) => Promise<unknown>;
  now?: () => number;
  later?: (fn: () => void, ms: number) => () => void;
}

export interface EarsPage extends EarsSeat {
  is(ws: Ws): boolean;
  /** What the relay says to it. */
  hear(f: ServerFrame): void;
  onEvent(e: EarsEvent): void;
  /** No word comes from the host any more. */
  lost(): void;
  /** Pause or Go on, pressed on a page here. */
  hand(what: unknown): void;
  stop(): void;
}

export function createEarsPage(d: EarsPageDeps): EarsPage {
  const now = d.now ?? (() => performance.now());
  const later = d.later ?? ((fn, ms) => { const h = setTimeout(fn, ms); return () => clearTimeout(h); });
  const seat = {} as Ws; // never a socket: the relay's words to it end in `hear`
  let wish: "on" | "off" | "gone" = "gone";
  let name: string | null = null;
  let joined = false;
  let stopped = false;
  /** Given and not done with; the first is the one that plays, or is next. */
  let queue: VoiceEvent[] = [];
  /** The first of them: told to play, and heard so far. */
  let playing: { id: string; started: boolean } | null = null;
  /** The clip whose start was already told: after a pause it plays again from its start. */
  let begun: string | null = null;
  let paused = false;
  /** It has sounded since its queue was last empty of a reply. */
  let speaking = false;
  /** More clips of the reply may come. */
  let turnOpen: (() => void) | null = null;
  let managerId: string | undefined;
  let ask = { n: 0, at: 0 };
  let until = 0;
  let asking: (() => void) | null = null;
  let wishing: (() => void) | null = null;
  let calls: Promise<unknown> = Promise.resolve();

  /** In order: a `stop` may not pass the `play` after it. */
  const call = (a: Args) => void (calls = calls.then(() => d.call(a)).catch(() => {
    if (a.stop || a.want === false) return; // the host is down: nothing sounds there
    if (a.play !== undefined) onEvent({ id: a.play, state: "no" });
    onEvent({ name: null });
  }));
  const frame = (f: Parameters<ReturnType<EarsPageDeps["relay"]>["onFrame"]>[1]) => { if (joined) d.relay().onFrame(seat, f); };
  function tell(o: { hand?: true; on?: false } = {}) {
    const reading = queue.length > 0;
    if (paused || !reading) { // the relay takes this as giving the voice back
      until = 0;
      asking?.();
      asking = null;
    }
    frame({ type: "vpage", audio: true, visible: false, input: false, talk: false, on: true, asks: true, paused, reading, ...o });
  }

  function openTurn(open: boolean) {
    turnOpen?.();
    turnOpen = open ? later(() => { turnOpen = null; quiet(); }, TURN_MS) : null;
    if (!open) quiet();
  }
  /** The sign goes out once nothing is left and nothing more is coming. */
  function quiet() {
    if (queue.length > 0 || turnOpen || !speaking) return;
    speaking = false;
    d.relay().again();
  }
  function silence() {
    if (playing) call({ stop: true });
    playing = null;
  }
  function clear() {
    silence();
    queue = [];
    begun = null;
    paused = speaking = false;
    until = 0;
    turnOpen?.();
    turnOpen = null;
    asking?.();
    asking = null;
  }

  function enter() {
    if (joined || stopped || wish !== "on" || name === null) return;
    joined = true;
    d.relay().join(seat, `ears-${crypto.randomUUID()}`, false, true);
    tell();
  }
  /** What is left goes to the next page. A clip that has begun counts as read: nothing is heard twice. */
  function quit() {
    if (!joined) return;
    const half = begun;
    clear();
    if (half) frame({ type: "vclip", id: half, state: "end" });
    frame({ type: "vbye" });
    tell({ on: false }); // and it does not come back: the relay forgets it
    frame({ type: "vbye" });
    joined = false;
    d.relay().leave(seat);
  }
  /** He no longer watches, or that computer no longer answers: the clip that sounds ends there first, and his pause stays his. */
  function settle() {
    if (wish === "on" && name !== null) return joined ? step() : enter();
    if (joined && !playing && !paused) quit();
  }

  /** Asks while there is something to read, and plays the first clip once it may. */
  function step() {
    if (!joined || paused || queue.length === 0) return;
    if (!asking) askNow();
    if (playing || until <= now()) return;
    if (wish !== "on" || name === null) return quit();
    playing = { id: queue[0]!.id, started: false };
    call({ play: queue[0]!.id });
    if (queue[1]) call({ load: queue[1].id }); // on its way while the first one sounds
  }
  function askNow() {
    asking = later(() => { asking = null; if (joined && !paused && queue.length > 0) askNow(); }, LEASE_ASK_MS);
    ask = { n: ask.n + 1, at: now() };
    frame({ type: "vask", n: ask.n });
  }

  function onClip(ev: VoiceEvent & { elsewhere?: true }) {
    if (ev.elsewhere) return;
    if (ev.stop) { clear(); return tell(); }
    if (ev.end) return openTurn(false);
    if (queue.some((c) => c.id === ev.id)) return;
    const dropped = ev.turn !== undefined && !ev.follows ? queue.filter((c) => c.turn !== undefined && c.turn !== ev.turn) : []; // a newer reply, as in a page's player
    if (dropped.length > 0) {
      queue = queue.filter((c) => !dropped.includes(c));
      if (playing && dropped.some((c) => c.id === playing?.id)) silence();
      begun = null;
      for (const c of dropped) frame({ type: "vclip", id: c.id, state: "end" });
    }
    const was = queue.length;
    const after = queue.findIndex((c) => c.turn !== undefined && c.turn === ev.turn && (c.seq ?? 0) > (ev.seq ?? 0) && c.id !== playing?.id);
    queue.splice(after < 0 ? was : after, 0, ev);
    openTurn(ev.turn !== undefined);
    if (was === 0) tell();
    else if (was === 1 && playing && !paused) call({ load: ev.id });
    step();
  }

  function onEvent(e: EarsEvent) {
    if (stopped) return;
    if ("name" in e) {
      name = e.name;
      settle();
      return d.relay().again();
    }
    if (playing?.id !== e.id) return;
    if (e.state === "started") {
      playing.started = true;
      begun = e.id;
      managerId = queue[0]?.managerId;
      speaking = true;
      frame({ type: "vclip", id: e.id, state: "start" });
      return d.relay().again();
    }
    if (e.state === "no") {
      if (!playing.started && begun === e.id) begun = null; // again after a pause, and it did not come: the next page reads it whole
      playing = null;
      return quit();
    }
    playing = null;
    begun = null;
    queue.shift();
    frame({ type: "vclip", id: e.id, state: "end" });
    if (queue.length === 0) tell(); // the relay also looks again whether the screen is watched
    quiet();
    settle();
  }

  function hearNow(f: ServerFrame) {
    if (!joined) return;
    if (f.type === "voice") onClip(f as VoiceEvent);
    else if (f.type === "vmay" && f.n === ask.n) {
      if (f.ms > 0) {
        until = leaseEnd(ask.at, f.ms);
        step();
      } else {
        clear();
        tell();
      }
    } else if (f.type === "vdrop") {
      clear();
      frame({ type: "vbye" });
    }
  }

  return {
    is: (ws) => ws === seat,
    hear: (f) => queueMicrotask(() => hearNow(f)),
    wants(w) {
      if (w === wish || stopped) return;
      wish = w;
      wishing?.();
      wishing = null;
      if (w === "on") {
        const again = () => {
          call({ want: true });
          wishing = later(() => { d.relay().again(); if (wish === "on") again(); }, WISH_EVERY_MS);
        };
        again();
      } else if (w === "off") call({ want: false });
      queueMicrotask(() => {
        if (w !== wish) return;
        if (w !== "off") return settle();
        name = null;
        quit();
      });
    },
    sign: () => (joined && name !== null && (paused || speaking) ? { state: paused ? "paused" : "speaking", name, ...(managerId !== undefined && { managerId }) } : null),
    onEvent,
    lost() {
      if (playing) onEvent({ id: playing.id, state: "no" });
      onEvent({ name: null });
    },
    hand(what) {
      if (!joined) return;
      if (what === "pause" && !paused && queue.length > 0) {
        paused = true;
        silence();
        tell();
      } else if (what === "go" && paused) {
        paused = false;
        if (wish !== "on" || name === null) return quit();
        tell({ hand: true });
        step();
      } else return;
      d.relay().again();
    },
    stop() {
      stopped = true;
      if (playing) call({ stop: true });
      wishing?.();
      asking?.();
      turnOpen?.();
    },
  };
}
