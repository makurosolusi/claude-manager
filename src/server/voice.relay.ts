import type { BrowserClip } from "../voice/voice.types.ts";
import type { Ws } from "./managers.hub.ts";
import type { ServerFrame } from "./managers.types.ts";

// One dashboard page reads a spoken reply aloud, however many are open. The page is picked when the first clip of a turn is announced, and
// only its socket gets the clips; the others get them marked `elsewhere` (a toast, no sound). What the reader has not finished is kept here,
// so when it closes or can no longer play, the next page goes on from there.

const PAGE_ID = /^[\w-]{1,64}$/;
/** A dropped line may come back: this long the reply waits for its page before another one takes over. */
const GRACE_MS = 5000;
/** With no page open a clip waits this long for one; a turn between two sentences keeps its reader this long. */
const HOLD_MS = 10_000;
const TURNS_MAX = 32;
const KEPT_MAX = 64;
const LOST_MAX = 32;
const CLEAN_CLOSE = [1000, 1001];
/** How well a page can read, best first. An old page (open since before an update) cannot say, so one that says it can play goes first. */
const RANK = { talks: 0, plays: 1, old: 2, silent: 3 } as const;

type VoiceEvent = { type: "voice" } & BrowserClip;

/** A hello'd owner socket; `page` is null for an old page, `told` = it was told another page speaks. */
interface Tab { ws: Ws; page: string | null; order: number; reported: boolean; audio: boolean; visible: boolean; talk: boolean; inputAt: number; told: boolean }

/** A reply turn, or one notice. */
interface Turn {
  /** Announced and not finished by the reader. */
  kept: { ev: VoiceEvent; at: number }[];
  end: VoiceEvent | null;
  over: boolean;
  at: number;
  /** Times it moved to another reader. It is a turn of its own there, counted from `base`: the page has no gap to wait for. */
  moves: number;
  base: number | null;
  started: boolean;
  /** Cut by the owner: its late clips go nowhere. */
  cut: boolean;
}

export interface VoiceRelayDeps {
  send: (ws: Ws, frame: ServerFrame) => void;
  /** Owner sockets (a read-only dashboard passes none). */
  tabs: () => Iterable<Ws>;
  now?: () => number;
  graceMs?: number;
}

export function createVoiceRelay(d: VoiceRelayDeps) {
  const now = d.now ?? Date.now;
  const known = new Map<Ws, Tab>();
  const turns = new Map<string, Turn>();
  const lost = new Set<string>(); // pages whose reply moved on while their line was down: they drop it once they are back
  let reader: Tab | null = null;
  let newest: Turn | null = null; // the latest reply turn; notices do not count
  let grace: ReturnType<typeof setTimeout> | null = null;
  let order = 0;

  const pages = (): Tab[] => [...d.tabs()].flatMap((ws) => known.get(ws) ?? []);
  const rank = (t: Tab) => (t.page === null ? RANK.old : t.talk ? RANK.talks : t.audio ? RANK.plays : RANK.silent);
  /** It reads now, or is between two sentences of a turn that goes on. */
  const busy = () => [...turns.values()].some((t) => t.kept.length > 0) || (newest !== null && !newest.cut && !newest.over && now() - newest.at < HOLD_MS);

  function pick(): Tab | null {
    const usable = pages().filter((t) => t.page === null || t.reported);
    return usable.sort((a, b) => rank(a) - rank(b) || Number(b.visible) - Number(a.visible) || b.inputAt - a.inputAt || b.order - a.order)[0] ?? null;
  }

  /** Who reads a new turn. While it reads, the reader stays (a second page would be a second voice), unless he talks in another page or
   *  this one makes no sound. An old page never says it is done, so it stays until a new one can play. */
  function choose(): Tab | null {
    const best = pick();
    if (!reader || !best) return reader && busy() ? reader : best;
    const old = reader.page === null;
    const better = rank(best) < rank(reader) && (best.talk || old || rank(reader) === RANK.silent);
    return (busy() || (old && rank(best) === RANK.old)) && !better ? reader : best;
  }

  function deliver(key: string, t: Turn, ev: VoiceEvent) {
    if (!reader) return;
    if (t.moves === 0) return d.send(reader.ws, ev);
    if (ev.seq === undefined) return d.send(reader.ws, { ...ev, again: true });
    t.base ??= ev.seq;
    d.send(reader.ws, { ...ev, turn: `${key}~${t.moves}`, seq: ev.seq - t.base, again: true });
  }

  /** The reader gets all it has not finished; once more the same when its line was down (it knows what it has). */
  function resend() {
    for (const [key, t] of turns) {
      for (const k of t.kept) deliver(key, t, k.ev);
      if (t.end) deliver(key, t, t.end);
    }
    tidy();
  }

  /** Turns that are over are forgotten, but not before a reader whose line is down got their end. */
  function tidy() {
    if (!reader || !known.has(reader.ws)) return;
    for (const [key, t] of turns) if (t.over && t.kept.length === 0) turns.delete(key);
  }

  function endGrace() { if (grace) clearTimeout(grace); grace = null; }

  function move(to: Tab | null) {
    if (to === reader) return;
    endGrace();
    const from = reader;
    const was = busy();
    reader = to;
    for (const [key, t] of turns) {
      if (from) { t.moves++; t.base = null; t.started = false; for (const k of t.kept) k.at = now(); }
      else t.kept = t.kept.filter((k) => now() - k.at <= HOLD_MS); // it waited for a page
      if (t.over && t.kept.length === 0) turns.delete(key);
    }
    if (from?.page && was) {
      if (known.has(from.ws)) d.send(from.ws, { type: "vdrop" });
      else {
        lost.add(from.page);
        if (lost.size > LOST_MAX) lost.delete(lost.values().next().value!);
      }
    }
    resend();
    tellPlaying();
  }

  function tellPlaying() {
    const on = [...turns.values()].some((t) => t.started);
    for (const t of pages()) {
      const told = on && t !== reader;
      if (t.page === null || t.told === told) continue;
      t.told = told;
      d.send(t.ws, { type: "vplaying", on: told });
    }
  }

  return {
    /** A socket said hello, with `page` as it sent it. The same page on a new line goes on with what it was reading. */
    join(ws: Ws, page: unknown) {
      const id = typeof page === "string" && PAGE_ID.test(page) ? page : null;
      const before = id === null ? undefined : [...known.values(), ...(reader ? [reader] : [])].find((t) => t.page === id);
      const tab: Tab = { page: id, reported: false, audio: false, visible: false, talk: false, inputAt: 0, ...before, ws, order: ++order, told: false };
      if (before) known.delete(before.ws);
      known.set(ws, tab);
      if (before && before === reader) {
        reader = tab;
        endGrace();
        resend();
      } else if (id !== null && lost.delete(id)) d.send(ws, { type: "vdrop" });
      if (!reader) move(pick());
    },
    /** The socket closed: for good, or its line dropped and may come back. */
    leave(ws: Ws, code: number) {
      known.delete(ws);
      if (reader?.ws !== ws) return;
      if (reader.page === null || CLEAN_CLOSE.includes(code) || !busy()) return move(pick());
      grace = setTimeout(() => move(pick()), d.graceMs ?? GRACE_MS);
    },
    /** `vpage`: what the page can do now. */
    onPage(ws: Ws, f: { audio?: unknown; visible?: unknown; input?: unknown; talk?: unknown }) {
      const tab = known.get(ws);
      if (!tab || tab.page === null || [f.audio, f.visible, f.input, f.talk].some((v) => typeof v !== "boolean")) return;
      Object.assign(tab, { reported: true, audio: f.audio, visible: f.visible, talk: f.talk }, f.input ? { inputAt: now() } : {});
      const best = pick();
      if (!reader || (rank(reader) === RANK.silent && best && rank(best) < RANK.silent)) move(best);
      tellPlaying();
    },
    /** `vclip`: taken only from the reader, on a clip it was given. */
    onClip(ws: Ws, id: unknown, state: unknown) {
      if (reader?.ws !== ws || (state !== "start" && state !== "end")) return;
      for (const t of turns.values()) {
        const i = t.kept.findIndex((k) => k.ev.id === id);
        if (i < 0) continue;
        if (state === "end") t.kept.splice(i, 1);
        t.started = t.kept.length > 0 && (t.started || state === "start");
      }
      tidy();
      tellPlaying();
    },
    /** A clip, the end of a turn, or the owner's stop, as the host announced it. */
    announce(ev: VoiceEvent) {
      if (ev.stop) {
        for (const t of turns.values()) Object.assign(t, { kept: [], started: false, cut: true });
        for (const t of pages()) d.send(t.ws, ev);
        return tellPlaying();
      }
      const key = ev.turn ?? ev.id;
      let t = turns.get(key);
      if (!t) {
        move(choose());
        t = { kept: [], end: null, over: ev.turn === undefined, at: 0, moves: 0, base: null, started: false, cut: false };
        turns.set(key, t);
        if (turns.size > TURNS_MAX) turns.delete(turns.keys().next().value!);
        if (ev.turn !== undefined) newest = t;
      } else if (!t.cut && !ev.end && !busy()) {
        move(choose()); // the turn was silent for long: he may sit at another page by now
        newest = t;
      }
      // A late clip of a turn that moved while a newer one is read: its page would take it for the newest and drop the newer one.
      if (t.cut || (t.moves > 0 && t !== newest && busy())) return;
      t.at = now();
      if (ev.end) [t.end, t.over] = [ev, true];
      else if (reader?.page !== null) { // an old reader never says what it finished
        t.kept.push({ ev, at: now() });
        if (t.kept.length > KEPT_MAX) t.kept.shift();
      }
      deliver(key, t, ev);
      tidy();
      if (!ev.end) for (const p of pages()) if (p !== reader && p.page !== null) d.send(p.ws, { ...ev, elsewhere: true });
    },
    stop: endGrace,
  };
}
