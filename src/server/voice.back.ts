import type { VoiceFrame } from "./managers.types.ts";
import { claimed, join, type Page, type Turn, type VoiceEvent } from "./voice.turns.ts";

// What comes back: a page on a new line says which clips it has and which it is done with (the server may have started since it gave them, or
// given the reply to another page meanwhile), and the host says again for a minute what it said, also his stop.

const DONE_MAX = 512;

/** What the relay lends for that. */
export interface Shelf {
  turns: Map<string, Turn>;
  seen: Set<string>;
  see: (id: string) => void;
  /** The open turns of a page. */
  of: (p: Page) => Turn[];
  takeFrom: (p: Page) => void;
  goTo: (p: Page) => void;
  send: (t: Turn, again: boolean) => void;
  now: number;
  /** The owner's last stop, on the host's clock. */
  stopAt: number;
}

/** His stop ends what was first announced before it; a page that reads something newer goes on. False when it ends nothing any more. */
export function cutBefore(ev: VoiceEvent, pages: Iterable<Page>, say: (p: Page, ev: VoiceEvent) => void, s: Shelf): boolean {
  const hit = [...s.turns.values()].filter((t) => !t.cut && t.first <= ev.at);
  if (ev.at <= s.stopAt && hit.length === 0) return false;
  const had = new Set(hit.map((t) => t.page));
  for (const t of hit) Object.assign(t, { kept: [], cut: true });
  for (const p of pages) {
    if (s.of(p).length > 0) { if (had.has(p)) s.takeFrom(p); continue; } // it gets the newer one again
    p.reading = p.paused = false;
    if (!p.ws) p.moved = true;
    else if (p.told) say(p, ev); // else it says first what it has, and drops what is older than the stop
  }
  return true;
}

/** `free`: nobody else reads now, so what `p` was reading it may read on. */
export function comeBack(p: Page, f: Extract<VoiceFrame, { type: "vpage" }>, free: boolean, s: Shelf): void {
  done(p, f.done, s);
  if (p.moved || !p.on) return s.takeFrom(p);
  adopt(p, f.have, free, s);
  const have = Array.isArray(f.have) ? f.have : [];
  const names = new Map(s.of(p).flatMap((t) => t.kept.map((k) => [k.id, t.name ?? k.turn] as const)));
  // What it has is another page's by now, or was heard. Given the same reply again it would mix the two up.
  if (!p.moved && have.some((c) => c && (!names.has(c.id) || names.get(c.id) !== c.turn))) s.takeFrom(p);
  // It may have dropped a turn meanwhile (voice off and on): it gets the rest as a new one.
  const has = new Set(have.map((c) => c?.id));
  for (const t of s.of(p)) if (t.kept.length ? t.kept.some((k) => has.has(k.id)) : p.reading) s.send(t, t.name !== null); else t.page = null;
}

function done(p: Page, ids: unknown, s: Shelf): void {
  for (const id of Array.isArray(ids) ? ids.slice(-DONE_MAX) : []) {
    s.see(id);
    for (const t of s.turns.values()) if (!t.page || t.page === p) t.kept = t.kept.filter((k) => k.id !== id);
  }
}

function adopt(p: Page, have: unknown, free: boolean, s: Shelf): void {
  const { turns } = s;
  const waits = new Set([...turns.values()].flatMap((t) => (t.page ? [] : t.kept.map((k) => k.id))));
  const all = claimed(have, (id) => s.seen.has(id) && !waits.has(id), s.now);
  const mine = all.filter((t) => (t.kept = t.kept.filter((k) => k.at > s.stopAt)).length > 0);
  const goOn = p.reading && !p.paused && free;
  const fits = mine.map((t) => join(turns, t)).every(Boolean) && mine.length === all.length;
  const stays = fits && (goOn || p.paused);
  if (goOn && stays) s.goTo(p);
  const own = new Map<string, Turn>();
  for (const t of mine) {
    for (const ev of t.kept) s.see(ev.id);
    t.page = p;
    own.set(turns.has(t.key) || own.has(t.key) ? `${t.key}~${t.kept[0]!.id}` : t.key, t);
  }
  const rest = [...turns];
  turns.clear();
  for (const [key, t] of [...own, ...rest]) turns.set(key, t); // what it was reading comes first
  if (all.length && !stays) s.takeFrom(p);
}
