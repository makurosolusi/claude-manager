import type { BrowserClip } from "../voice/voice.types.ts";
import type { Ws } from "./managers.hub.ts";
import { VOICE_LINE_MS, type ServerFrame } from "./managers.types.ts";

// One dashboard page reads a spoken reply aloud, however many are open. The page is picked when the first clip of a turn is announced, and
// only its socket gets the clips; the others get them marked `elsewhere` (a toast, no sound). Each page says what it can do and what it is
// doing (`vpage`). What the reader has not finished is kept here, so when it closes or can no longer play, another page goes on from there.

const PAGE_ID = /^[\w-]{1,64}$/;
/** With no page open a clip waits this long for one; a turn between two sentences still goes on this long. */
const HOLD_MS = 10_000;
const TURNS_MAX = 32;
const KEPT_MAX = 64;
const LOST_MAX = 32;
const CLEAN_CLOSE = [1000, 1001];
/** How well a page can read, best first. An old page (open since before an update) cannot say, so one that says it can play goes first. */
const RANK = { talks: 0, plays: 1, old: 2, silent: 3, off: 4 } as const;

type VoiceEvent = { type: "voice" } & BrowserClip;

/** What a page says about itself: `on` sound is switched on, `paused` he paused it there, `reading` a player there is active. */
interface Facts { audio: boolean; visible: boolean; talk: boolean; on: boolean; paused: boolean; reading: boolean }
/** A hello'd owner socket; `page` is null for an old page, `told` = it was told another page speaks (null: nothing said on this line yet). */
interface Tab extends Facts { ws: Ws; page: string | null; order: number; reported: boolean; inputAt: number; told: boolean | null }

/** A reply turn, or one notice. */
interface Turn {
  /** Announced and not finished by the reader. */
  kept: { ev: VoiceEvent; at: number }[];
  end: VoiceEvent | null;
  over: boolean;
  /** Its last clip came, or was finished, at. */
  at: number;
  /** Times it moved to another reader. It is a turn of its own there, counted from `base`: the page has no gap to wait for. */
  moves: number;
  base: number | null;
  /** It has been heard. */
  started: boolean;
  /** Cut by the owner, or left behind paused: its late clips go nowhere. */
  cut: boolean;
  /** It came just after this server started and no page finished a clip of it: the page that was reading it may not have said so yet. */
  early: boolean;
}

export interface VoiceRelayDeps {
  send: (ws: Ws, frame: ServerFrame) => void;
  /** Owner sockets (a read-only dashboard passes none). */
  tabs: () => Iterable<Ws>;
  now?: () => number;
  graceMs?: number;
  holdMs?: number;
}

export function createVoiceRelay(d: VoiceRelayDeps) {
  const now = d.now ?? Date.now;
  const graceMs = d.graceMs ?? VOICE_LINE_MS.move;
  const holdMs = d.holdMs ?? HOLD_MS;
  const born = now();
  const known = new Map<Ws, Tab>();
  const turns = new Map<string, Turn>();
  const lost = new Set<string>(); // pages whose reply moved on or was stopped while their line was down: they drop it once they are back
  let reader: Tab | null = null;
  let newest: Turn | null = null; // the latest reply turn; notices do not count
  let grace: ReturnType<typeof setTimeout> | null = null; // the reader's line dropped a moment ago
  let silence: ReturnType<typeof setTimeout> | null = null; // the reply is between two sentences
  let stopped = false;
  let order = 0;

  const after = (fn: () => void, ms: number) => (stopped ? null : setTimeout(fn, ms));
  const pages = (): Tab[] => [...d.tabs()].flatMap((ws) => known.get(ws) ?? []);
  const rank = (t: Tab) => (t.page === null ? RANK.old : !t.on ? RANK.off : t.talk ? RANK.talks : t.audio ? RANK.plays : RANK.silent);
  /** It said that it can make sound. */
  const can = (t: Tab) => rank(t) <= RANK.plays;
  const open = (t: Turn | null) => t !== null && !t.cut && !t.over && now() - t.at < holdMs;
  /** The reader has clips to finish, or is between two sentences of a turn that goes on. */
  const goesOn = () => [...turns.values()].some((t) => t.kept.length > 0) || open(newest);
  const busy = () => !reader?.paused && (goesOn() || !!reader?.reading);

  function pick(): Tab | null {
    const usable = pages().filter((t) => t.page === null || t.reported);
    return usable.sort((a, b) => rank(a) - rank(b) || Number(b.visible) - Number(a.visible) || b.inputAt - a.inputAt || b.order - a.order)[0] ?? null;
  }

  /** Who reads a new turn. While it reads, the reader stays (a second page would be a second voice), unless he talks in another page or
   *  this one makes no sound. An old page never says it is done, so it stays until a new one can play. A paused one stays while he is there. */
  function choose(): Tab | null {
    const best = pick();
    if (!reader || !best) return reader ?? best;
    if (!known.has(reader.ws)) return grace || !can(best) ? reader : best;
    const old = reader.page === null;
    if (rank(best) < rank(reader) && (best.talk || old || rank(reader) >= RANK.silent)) return best;
    if (reader.paused) return best.inputAt > reader.inputAt ? best : reader;
    return busy() || (old && rank(best) === RANK.old) ? reader : best;
  }

  /** Something changed: is there a page that must take over what is being read? */
  function settle() {
    const best = pick();
    if (!reader || !best) return move(reader ?? best);
    if (grace || reader.paused) return; // his pause stays where it is until a new turn
    if (known.has(reader.ws) ? rank(reader) >= RANK.silent && rank(best) < rank(reader) : goesOn() && can(best)) move(best);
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

  /** The page drops what it reads: now, or once its line is back. */
  function drop(t: Tab) {
    t.reading = t.paused = false;
    if (known.has(t.ws)) return d.send(t.ws, t.page === null ? { type: "voice", id: "moved", text: "", at: now(), end: true, stop: true } : { type: "vdrop" });
    if (t.page === null) return;
    lost.add(t.page);
    if (lost.size > LOST_MAX) lost.delete(lost.values().next().value!);
  }

  /** `same`: the page was reading these very turns before this server started. */
  function move(to: Tab | null, same = false) {
    if (to === reader) return;
    endGrace();
    const from = reader;
    if (from && (from.page === null || goesOn() || from.reading || from.paused)) drop(from);
    reader = to;
    for (const [key, t] of turns) {
      if (!from) t.kept = t.kept.filter((k) => now() - k.at <= HOLD_MS); // it waited for a page
      else if (!same) { t.moves++; t.base = null; for (const k of t.kept) k.at = now(); }
      if (t.over && t.kept.length === 0) turns.delete(key);
    }
    resend();
    tellPlaying();
  }

  function cutAll() { for (const t of turns.values()) Object.assign(t, { kept: [], end: null, cut: true }); }

  /** Tells the other pages whether the reply goes on, also between two sentences; `answer` hears it in any case. */
  function tellPlaying(answer?: Tab) {
    const on = (!!reader?.reading && can(reader)) || [...turns.values()].some((t) => t.started && (t.kept.length > 0 || (t === newest && open(t))));
    if (silence) clearTimeout(silence);
    silence = on && open(newest) ? after(() => tellPlaying(), newest!.at + holdMs - now()) : null;
    for (const t of pages()) {
      const told = on && t !== reader;
      if (t.page === null || t.told === told || (t.told === null && t !== answer)) continue;
      t.told = told;
      d.send(t.ws, { type: "vplaying", on: told });
    }
  }

  return {
    /** A socket said hello, with `page` as it sent it. The same page on a new line goes on with what it was reading. */
    join(ws: Ws, page: unknown) {
      const id = typeof page === "string" && PAGE_ID.test(page) ? page : null;
      const before = id === null ? undefined : [...known.values(), ...(reader ? [reader] : [])].find((t) => t.page === id);
      const nothing: Facts = { audio: false, visible: false, talk: false, on: true, paused: false, reading: false };
      const tab: Tab = { page: id, reported: false, inputAt: 0, ...nothing, ...before, ws, order: ++order, told: null };
      if (before) known.delete(before.ws);
      known.set(ws, tab);
      if (before && before === reader) {
        reader = tab;
        endGrace();
        resend();
      }
      if (!reader) move(pick());
    },
    /** The socket closed: for good, or its line dropped and may come back. */
    leave(ws: Ws, code: number) {
      known.delete(ws);
      if (stopped || reader?.ws !== ws) return;
      if (reader.page === null || CLEAN_CLOSE.includes(code) || !(goesOn() || reader.reading || reader.paused)) return move(pick());
      grace = after(() => { grace = null; settle(); }, graceMs);
    },
    /** `vpage`: what the page can do and is doing. A page of an earlier build does not say the last four. */
    onPage(ws: Ws, f: { audio?: unknown; visible?: unknown; input?: unknown; talk?: unknown; ago?: unknown; on?: unknown; paused?: unknown; reading?: unknown }) {
      const tab = known.get(ws);
      if (!tab || tab.page === null || [f.audio, f.visible, f.input, f.talk].some((v) => typeof v !== "boolean")) return;
      const first = tab.told === null;
      Object.assign(tab, { reported: true, audio: f.audio, visible: f.visible, talk: f.talk, on: f.on !== false, paused: f.paused === true, reading: f.reading === true }, f.input ? { inputAt: now() - (typeof f.ago === "number" && f.ago > 0 ? f.ago : 0) } : {});
      if (first && lost.delete(tab.page)) drop(tab);
      else if (tab.reading && tab !== reader) {
        if (can(tab) && (!reader || !(busy() || reader.paused))) move(tab);
        else if (first && busy()) { // this server is new, and another page got the reply meanwhile
          if (newest?.early && can(tab)) move(tab, true);
          else drop(tab);
        }
      }
      settle();
      tellPlaying(tab); // after a `vdrop`: a page that paused for its line goes on at this answer
    },
    /** `vclip`: taken only from the reader, on a clip it was given. */
    onClip(ws: Ws, id: unknown, state: unknown) {
      if (reader?.ws !== ws || (state !== "start" && state !== "end")) return;
      for (const t of turns.values()) {
        const i = t.kept.findIndex((k) => k.ev.id === id);
        if (i < 0) continue;
        if (state === "start") t.started = true;
        else { t.kept.splice(i, 1); t.early = false; t.at = now(); }
      }
      tidy();
      tellPlaying();
    },
    /** A clip, the end of a turn, or the owner's stop, as the host announced it. */
    announce(ev: VoiceEvent) {
      if (ev.stop) {
        cutAll();
        for (const t of pages()) { t.reading = t.paused = false; d.send(t.ws, ev); }
        if (reader && !known.has(reader.ws)) { drop(reader); endGrace(); reader = null; move(pick()); }
        return tellPlaying();
      }
      const key = ev.turn ?? ev.id;
      let t = turns.get(key);
      if (!t) {
        const to = choose();
        if (reader?.paused && to !== reader) cutAll(); // he left it paused: it ends there
        move(to);
        t = { kept: [], end: null, over: ev.turn === undefined, at: 0, moves: 0, base: null, started: false, cut: false, early: now() - born < graceMs };
        turns.set(key, t);
        if (turns.size > TURNS_MAX) turns.delete(turns.keys().next().value!);
        if (ev.turn !== undefined) newest = t;
      } else if (!t.cut && !ev.end && !busy() && !reader?.paused) {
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
      tellPlaying();
      if (!ev.end) for (const p of pages()) if (p !== reader && p.page !== null) d.send(p.ws, { ...ev, elsewhere: true });
    },
    stop() {
      stopped = true;
      endGrace();
      if (silence) clearTimeout(silence);
      silence = null;
    },
  };
}
