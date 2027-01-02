import type { Ws } from "./managers.hub.ts";
import type { EarsSign, ServerFrame, VoiceFrame } from "./managers.types.ts";
import { type Hold, heldUntil, LEASE, LEASE_ASK_MS, type LeaseTimes, mayHave, oldUntil, startUntil } from "./voice.lease.ts";
import { comeBack, cutBefore } from "./voice.back.ts";
import { hand, named, newPage, newTurn, opensOver, type Page, passed, pick, RANK, rank, tidy, type Turn, unheardAt, type VoiceEvent } from "./voice.turns.ts";
import type { Viewed } from "../voice/voice.viewed.ts";

// One dashboard page reads a spoken reply aloud, however many are open (docs/plans/one-voice-lease-t2345.md). Only the reader's socket gets
// the clips; the others get them marked `elsewhere` (a toast, no sound). A page speaks only with a lease (voice.lease.ts), so who gets the
// reply can be decided freely: no one hears two voices. What a page has not finished is kept here and goes on in another one when it is gone.

const PAGE_ID = /^[\w-]{1,64}$/;
/** A turn between two sentences still goes on this long. */
const HOLD_MS = 10_000;
/** With no page connected that has voice on, a clip waits this long. */
const KEEP_MS = 60_000;
const SEEN_MAX = 8192;
const PAGES_MAX = 32;
/** The host hears this often which pages are open, so one that restarted learns it again. */
const PAGES_EVERY_MS = 60_000;
/** A page that reloads is gone for a moment; the host hears of a page less only when it stays away this long. */
const PAGE_GONE_MS = 5_000;

/** Dashboard pages that are open, and those of them with voice on; `talk`: in one he speaks into the microphone. */
export interface PagesOpen { open: number; on: number; talk?: true }

/** The ears (voice.ears.page.ts) as the relay needs them. */
export interface EarsSeat {
  /** Said at every step: `on` = this screen is watched and a page here has its voice on, `off` = he switched it off, `gone` = neither. */
  wants(w: "on" | "off" | "gone"): void;
  /** What a page here shows of them. */
  sign(): EarsSign | null;
}

export interface VoiceRelayDeps {
  send: (ws: Ws, frame: ServerFrame) => void;
  /** Only ever goes forward, and never faster than time. */
  now?: () => number;
  times?: Partial<LeaseTimes>;
  holdMs?: number;
  /** Runs `fn` after `ms`; returns what cancels it. */
  later?: (fn: () => void, ms: number) => () => void;
  /** Whether this computer's screen is watched from another one; without it every page counts as heard. */
  viewed?: Viewed;
  /** Tells the host which pages are open: at a change, and every minute while one is. */
  pages?: (n: PagesOpen) => void;
  /** The computer from which this screen is watched; it joins as a page of its own. */
  ears?: EarsSeat;
}

export function createVoiceRelay(d: VoiceRelayDeps) {
  const now = d.now ?? (() => performance.now());
  const later = d.later ?? ((fn, ms) => { const h = setTimeout(fn, ms); return () => clearTimeout(h); });
  const times: LeaseTimes = { ...LEASE, ...d.times };
  const holdMs = d.holdMs ?? HOLD_MS;
  const patience = times.ms + times.margin;
  const pages = new Set<Page>();
  const lines = new Map<Ws, Page>();
  const turns = new Map<string, Turn>();
  const seen = new Set<string>();
  const known = startUntil(now(), times); // by then the pages that were open are back: one that comes later was just opened
  let voice: Hold<Page> = { by: null, until: known };
  let reader: Page | null = null;
  let wake: (() => void) | null = null;
  let stopped = false;
  let hostKnows: PagesOpen = { open: 0, on: 0 };
  let tellAgain: (() => void) | null = null;
  let fewer: { n: PagesOpen; cancel: () => void } | null = null; // a page is gone, and may come back
  let order = 0;
  let seenAt = now(); // when a page with voice on was last here
  let stopAt = -1; // his last stop, on the host's clock

  const goesOn = (t: Turn) => !t.cut && !t.over && now() - t.at < holdMs;
  const open = (t: Turn) => !t.cut && (t.kept.length > 0 || goesOn(t));
  const of = (p: Page | null) => [...turns.values()].filter((t) => t.page === p && open(t));
  const busy = (p: Page) => p.reading || p.paused || of(p).length > 0;
  const live = (p: Page) => p.ws !== null && p.told;
  const next = (not?: Page) => pick(lines.values(), not);
  const say = (p: Page, f: ServerFrame) => { if (p.ws) d.send(p.ws, f); };
  const shelf = () => ({ turns, seen, see, of, takeFrom, goTo, send, now: now(), stopAt });
  const see = (id: string) => { seen.add(id); if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value!); };

  function deliver(t: Turn, ev: VoiceEvent, again: boolean) {
    const p = t.page!;
    if (!live(p)) return;
    if (p.old) return pour(t, p, again);
    say(p, named(t, ev, again) as ServerFrame);
    p.alive = Math.max(p.alive, now() + patience);
  }
  /** An earlier build plays without asking, so the voice is taken until its clips must be over. It gets no more ahead than a server that
   *  starts waits, for that one cannot know of them. */
  function pour(t: Turn, p: Page, again: boolean) {
    for (let ev = t.kept[0]; ev; ev = t.kept[0]) {
      const until = oldUntil(voice, p, ev.text, now());
      if (voice.by === p && voice.until > now() && until > startUntil(now(), times)) return;
      voice = { by: p, until };
      say(p, named(t, ev, again) as ServerFrame);
      t.kept.shift();
    }
    if (t.end) say(p, named(t, t.end, again) as ServerFrame);
    t.end = null;
  }
  function give(t: Turn, p: Page) {
    const again = t.sent;
    hand(t, p);
    t.sent = true;
    if (!p.old) p.alive = Math.max(p.alive, now() + patience);
    send(t, again);
  }
  function send(t: Turn, again: boolean) {
    for (const ev of [...t.kept]) deliver(t, ev, again);
    if (t.end) deliver(t, t.end, again);
  }

  /** What `p` has left waits here for the next page; `p` drops it, now or once its line is back. */
  function takeFrom(p: Page) {
    for (const t of of(p)) Object.assign(t, { page: null, started: false });
    p.reading = p.paused = false;
    p.moved = true;
    if (live(p)) say(p, { type: "vdrop" });
  }
  function goTo(p: Page) {
    if (reader === p) return;
    if (reader && !reader.old && !reader.paused && busy(reader)) takeFrom(reader); // his pause stays where it is
    reader = p;
  }

  const mark = () => { const on = d.viewed?.on() ?? false; for (const p of pages) p.unheard = p.here && on; };
  const look = () => d.viewed?.check(step);
  /** Where everything stands is worked out again after each event, and when the next limit passes. */
  function step() {
    wake?.();
    wake = null;
    if (stopped) return;
    mark();
    const t0 = now();
    if ([...lines.values()].some((p) => live(p) && rank(p) !== RANK.off)) seenAt = t0;
    else if (t0 - seenAt > KEEP_MS) for (const t of turns.values()) if (t0 - t.at > KEEP_MS) Object.assign(t, { kept: [], cut: true });
    for (const p of pages) {
      if (p.alive > t0 || (live(p) && p.paused)) continue;
      if (of(p).length === 0) { if (!p.ws) p.paused = false; continue; }
      if (live(p) && !p.reading && of(p).every((t) => t.kept.length === 0)) continue; // it has nothing to ask for
      const other = next(p);
      if (!other || rank(other) === RANK.off) continue; // it may come back
      takeFrom(p);
      p.away = true;
      if (reader === p) reader = other;
    }
    if (reader && rank(reader) >= RANK.ears && !reader.paused && of(reader).length > 0 && !of(reader).some((t) => t.started)) {
      const other = next(reader);
      if (other && rank(other) < rank(reader)) goTo(other);
    }
    const best = next();
    if (!reader || (!busy(reader) && (!reader.ws || (best && of(null).length > 0 && (reader.away || rank(best) < rank(reader)))))) reader = best;
    for (const t of turns.values()) {
      if (!t.page?.old || t.kept.length === 0) continue;
      if (t.page === reader) pour(t, t.page, t.name !== null); else t.page = null;
    }
    feed(t0);
    if (reader && reader.ask !== null && mayHave(voice, reader, t0)) allow(reader, t0);
    tellPlaying();
    tellUnheard();
    if (d.ears) tellEars(d.ears);
    if (d.pages) countPages();
    tidy(turns, open);
    for (const p of pages) if (!p.ws && p !== voice.by && p !== reader && of(p).length === 0 && (!p.moved || pages.size > PAGES_MAX)) pages.delete(p);
    arm(t0);
  }

  /** Waiting turns go to the reader one at a time: a page would take a second one for the newer reply and drop the first. */
  function feed(t0: number) {
    for (const t of turns.values()) {
      if (t.page || t.cut || t.kept.length === 0) continue;
      if (!reader || !canTake(reader, t0) || of(reader).length > 0) return;
      give(t, reader);
    }
  }
  /** Not after a server start, before the pages had time to say what they are done with. */
  const canTake = (p: Page, t0: number) => live(p) && !p.paused && !p.away && rank(p) !== RANK.off && !passed(p, next()) && (mayHave(voice, p, t0) || (!p.old && voice.by !== null));

  function allow(p: Page, t0: number) {
    if (voice.by?.old && voice.by !== p) say(voice.by, { type: "voice", id: "moved", text: "", at: Date.now(), end: true, stop: true });
    voice = { by: p, until: heldUntil(t0, times.ms, times) };
    p.alive = Math.max(p.alive, voice.until);
    say(p, { type: "vmay", n: p.ask!, ms: times.ms });
    p.ask = null;
  }
  const free = (p: Page) => { if (voice.by === p) voice = { by: null, until: now() }; };

  /** Tells the other pages whether the reply goes on, also between two sentences. */
  function tellPlaying() {
    const on = reader !== null && of(reader).some((t) => t.started);
    for (const p of lines.values()) {
      const told = on && p !== reader;
      if (p.old || !p.told || p.playing === told) continue;
      p.playing = told;
      say(p, { type: "vplaying", on: told });
    }
  }

  function tellUnheard() {
    const at = unheardAt(reader, next());
    for (const p of lines.values()) if (!p.old && p.told && p.warned !== (p === at)) say(p, { type: "vunheard", on: (p.warned = p === at) });
  }

  /** Live pages; switching voice off says goodbye too, and the page stays. */
  const shown = () => [...lines.values()].filter((p) => !p.ears && live(p) && (!p.away || !p.on));
  function tellEars(ears: EarsSeat) {
    const here = shown().filter((p) => p.here && !p.old);
    ears.wants(here.length === 0 || !d.viewed?.on() ? "gone" : here.some((p) => p.on) ? "on" : "off");
    const sign = ears.sign();
    const text = sign && JSON.stringify(sign);
    for (const p of here) if (p.sign !== text) { p.sign = text; say(p, { type: "vears", ...(sign ?? { state: "idle" as const }) }); }
  }

  function countPages() {
    const here = shown();
    const n: PagesOpen = { open: here.length, on: here.filter((p) => rank(p) !== RANK.off).length, ...(here.some((p) => p.talk || p.mic) && { talk: true as const }) };
    const same = (o: PagesOpen) => n.open === o.open && n.on === o.on && n.talk === o.talk;
    if (fewer && same(fewer.n)) return;
    fewer?.cancel();
    fewer = null;
    if (same(hostKnows)) return;
    if (n.open >= hostKnows.open || n.on > hostKnows.on || (n.talk && !hostKnows.talk)) return tellPages(n);
    fewer = { n, cancel: later(() => { fewer = null; tellPages(n); }, PAGE_GONE_MS) };
  }
  function tellPages(n: PagesOpen) {
    hostKnows = n;
    tellAgain?.();
    tellAgain = n.open > 0 ? later(() => tellPages(hostKnows), PAGES_EVERY_MS) : null;
    d.pages?.(n);
  }

  function arm(t0: number) {
    const at = [voice.until, ...(voice.by?.old && of(voice.by).some((t) => t.kept.length > 0) ? [t0 + LEASE_ASK_MS] : []), ...[...pages].filter(busy).map((p) => p.alive), ...[...turns.values()].filter((t) => !t.cut).map((t) => t.at + holdMs)]
      .filter((x) => x > t0 && x < Infinity);
    if (at.length) wake = later(step, Math.min(...at) - t0);
  }

  function onPage(p: Page, f: Extract<VoiceFrame, { type: "vpage" }>) {
    if ([f.audio, f.visible, f.input, f.talk].some((v) => typeof v !== "boolean")) return;
    const first = !p.told || f.have !== undefined, opened = p.opened; // `have` on the same line: it said goodbye and is shown again
    const starts = f.hand === true || (f.talk && !p.talk);
    if (f.visible || (f.on !== false) !== p.on) p.away = false;
    Object.assign(p, { told: true, opened: false, old: f.asks !== true, audio: f.audio, visible: f.visible, talk: f.talk, mic: f.mic === true, on: f.on !== false, paused: f.paused === true, reading: f.reading === true });
    if (f.input) p.inputAt = now() - (typeof f.ago === "number" && f.ago > 0 ? f.ago : 0);
    if (p.old) { p.alive = Infinity; return step(); }
    if (p.paused || !p.reading) free(p);
    if (!p.on && !first && of(p).length > 0) takeFrom(p);
    if (first) {
      p.away = false;
      if (f.fresh === true && voice.by === null) voice = { by: p, until: voice.until }; // of an earlier server; only one page can have it
      comeBack(p, f, !reader || reader === p || voice.by !== reader, shelf());
    }
    if (starts || (opened && opensOver(p, reader, of(reader)))) goTo(p);
    step();
    look();
  }

  function onAsk(p: Page, n: unknown) {
    if (typeof n !== "number" || p.old || !p.told) return;
    p.away = false;
    if (!p.moved && (!reader || !busy(reader))) reader = p;
    if (p === reader) p.ask = n;
    else {
      for (const t of of(p)) t.page = null;
      say(p, { type: "vmay", n, ms: 0 });
    }
    step();
  }

  /** It is silent: the answer to a `vdrop`, or it closes, or voice was switched off there. */
  function onBye(p: Page) {
    free(p);
    p.ask = null;
    if (p.moved) p.moved = p.away = false; // it is there after all
    else {
      for (const t of turns.values()) if (t.page === p) Object.assign(t, { page: null, started: false });
      p.reading = p.paused = false;
      p.away = true;
      p.moved = p.on; // it closes; should it live on, what it holds is no longer its own
      if (reader === p) reader = null;
    }
    step();
  }

  function onClip(p: Page, id: unknown, state: unknown) {
    if (state !== "start" && state !== "end") return;
    for (const t of of(p)) {
      if (!t.kept.some((k) => k.id === id)) continue;
      if (state === "start") t.started = true;
      else { t.kept = t.kept.filter((k) => k.id !== id); t.at = now(); }
    }
    step();
  }

  return {
    /** A socket said hello, with `page` as it sent it. The same page on a new line goes on with what it was reading. */
    join(ws: Ws, page: unknown, here = false, ears = false) {
      const id = typeof page === "string" && PAGE_ID.test(page) ? page : null;
      const p = [...pages].find((x) => id !== null && x.id === id) ?? newPage(id, now() >= known && !seen.has(`page ${id}`));
      see(`page ${id}`); // a page is forgotten when its line closes, but it is opened only once
      if (p.ws) lines.delete(p.ws);
      Object.assign(p, { ws, here, ears, sign: null, order: ++order, told: id === null, playing: null, warned: false, ask: null });
      pages.add(p);
      lines.set(ws, p);
      step();
      look();
    },
    /** The socket closed. That says nothing about the page: it may come back, and it may still speak. */
    leave(ws: Ws) {
      const p = lines.get(ws);
      lines.delete(ws);
      if (!p) return;
      Object.assign(p, { ws: null, told: false, ask: null, reading: false });
      if (p.old) {
        for (const t of of(p)) t.page = null; // what it was given ends there; the rest of the turn goes on elsewhere
        pages.delete(p);
        if (reader === p) reader = null;
      } else if (p.paused) p.alive = now() + patience;
      step();
    },
    /** What an outside voice key needs to know of the page on this line; null for one that said nothing of its voice (a terminal's own window has none). */
    page(ws: Ws): { talk: boolean; mic: boolean; inputAt: number } | null {
      const p = lines.get(ws);
      return p?.told ? { talk: p.talk, mic: p.mic, inputAt: p.inputAt } : null;
    },
    /** What a page said. */
    onFrame(ws: Ws, f: VoiceFrame) {
      const p = lines.get(ws);
      if (!p || p.id === null) return;
      p.alive = Math.max(p.alive, now() + patience);
      if (f.type === "vpage") onPage(p, f);
      else if (f.type === "vclip") onClip(p, f.id, f.state);
      else if (f.type === "vask") onAsk(p, f.n);
      else onBye(p);
    },
    /** A clip, the end of a turn, or the owner's stop, as the host announced it. */
    announce(ev: VoiceEvent) {
      if (seen.has(ev.id)) return;
      see(ev.id);
      look();
      mark();
      if (ev.stop) {
        if (!cutBefore(ev, pages, (p, e) => say(p, e as ServerFrame), shelf())) return;
        stopAt = Math.max(stopAt, ev.at);
        return step();
      }
      const key = ev.turn ?? ev.id;
      let t = turns.get(key);
      if (t?.cut) return;
      if (!t || (!ev.end && of(t.page).length === 0)) { // a new turn, or one that was silent for long: he may sit at another page by now
        const best = next();
        if (best && (!reader || (reader.old ? !best.old : !busy(reader)))) reader = best;
        else if (best && reader?.paused && best.inputAt > reader.inputAt && rank(best) < RANK.off) reader = best;
        if (t && t.page !== reader) t.page = null;
      }
      const isNew = !t;
      if (!t) turns.set(key, (t = { ...newTurn(key, ev.turn === undefined, now(), ev.at), early: voice.by === null && now() < voice.until }));
      t.at = now();
      if (ev.end) { t.end = ev; t.over = true; }
      else t.kept.push(ev);
      if (t.page?.old && t.page !== reader) t.page = null; // it plays without asking, and the voice may be another page's by now
      if (t.page) deliver(t, ev, t.name !== null);
      else if (isNew && !ev.end && reader && !reader.old && canTake(reader, now()) && !of(null).some((o) => o !== t && o.kept.length > 0)) give(t, reader);
      step();
      if (!ev.end) for (const p of lines.values()) if (p !== t.page && !p.old && p.told) say(p, { ...ev, elsewhere: true } as ServerFrame);
    },
    /** The ears do something else, or it is time to see whether the screen is still watched. */
    again: () => { step(); look(); },
    stop: () => { stopped = true; wake?.(); tellAgain?.(); fewer?.cancel(); },
  };
}
