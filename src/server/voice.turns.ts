import { CLIP_MAX_BYTES } from "../voice/voice.clips.ts";
import type { BrowserClip } from "../voice/voice.types.ts";
import type { Ws } from "./managers.hub.ts";

// What the voice relay (voice.relay.ts) knows of the pages and of the replies being read. No clock, no socket.

export type VoiceEvent = { type: "voice"; base?: number } & BrowserClip;

/** What waits is bounded by its size, as the clips themselves are. A report can be 400 clips, and a few reports can wait in a row. */
const KEPT_BYTES = CLIP_MAX_BYTES;
/** A clip's ids and numbers, beside its text. */
const CLIP_BYTES = 300;
/** Clips a page may say it has. */
const HAVE_MAX = 4096;
const TURNS_MAX = 32;
const CLIP_ID = /^[\w-]{1,64}$/;

/** A dashboard page; it outlives its socket. */
export interface Page {
  id: string | null;
  ws: Ws | null;
  order: number;
  /** It has said on this line what it can do. */
  told: boolean;
  /** Of an earlier build: it speaks without asking and never says it is done. */
  old: boolean;
  audio: boolean; visible: boolean; talk: boolean; on: boolean; paused: boolean; reading: boolean;
  inputAt: number;
  /** A dictation runs there; only the outside voice keys read it, never `rank`. */
  mic: boolean;
  /** Its unanswered question. */
  ask: number | null;
  /** Not heard from by then, its reply goes to another page. */
  alive: number;
  /** It was not heard from in time, or said goodbye: nothing goes to it until it speaks up. */
  away: boolean;
  /** What it was reading went elsewhere, and it has not confirmed that it dropped it. */
  moved: boolean;
  /** Last told whether another page speaks; null: nothing said on this line. */
  playing: boolean | null;
  /** He just opened it (not known here before), and it has not said yet what it can do. */
  opened: boolean;
  /** It is on the computer this server runs on. */
  here: boolean;
  /** It is here while this computer's screen is watched from another one, where its sound does not arrive. */
  unheard: boolean;
  /** Last told on this line that he does not hear it. */
  warned: boolean;
  /** No page but the computer from which this screen is watched (voice.ears.page.ts). */
  ears: boolean;
  /** What it was last told on this line of what those ears do. */
  sign: string | null;
}

/** A reply turn, or one notice. */
export interface Turn {
  key: string;
  /** Who has it; null: it waits here. */
  page: Page | null;
  /** Announced and not finished by its page. */
  kept: VoiceEvent[];
  end: VoiceEvent | null;
  over: boolean;
  /** Its last clip came, or was finished, at. */
  at: number;
  /** First announced at, on the host's clock. */
  first: number;
  /** For a page that gets it from the middle it is a turn of its own, counted from `base`: there is no gap to wait for. */
  name: string | null;
  base: number;
  sent: boolean;
  /** Announced as this server started: an earlier one may have given it out, and a page takes no turn again that it dropped. */
  early?: boolean;
  started: boolean;
  cut: boolean;
}

export const RANK = { talks: 0, plays: 1, ears: 2, unheard: 3, silent: 4, off: 5 } as const;
const able = (p: Page): number => (p.old ? RANK.plays : !p.on ? RANK.off : p.ears ? RANK.ears : p.talk ? RANK.talks : p.audio ? RANK.plays : RANK.silent);
/** How well a page can read, best first. One that would play where he does not hear it comes after every page that can sound elsewhere. */
export const rank = (p: Page): number => (p.unheard && able(p) === RANK.plays ? RANK.unheard : able(p));

export const newPage = (id: string | null, opened: boolean): Page => ({ id, ws: null, order: 0, opened, told: id === null, old: id === null, audio: false, visible: false,
  talk: false, mic: false, on: true, paused: false, reading: false, inputAt: 0, ask: null, alive: id === null ? Infinity : 0, away: false, moved: false, playing: null,
  here: false, unheard: false, warned: false, ears: false, sign: null });

/** `p` would read where he does not hear it, and `best` can sound elsewhere: no new turn goes to `p`. */
export const passed = (p: Page, best: Page | null): boolean => rank(p) === RANK.unheard && best !== null && rank(best) < RANK.unheard;

/** The page to say on it that he does not hear it: the one that reads, or would, while no better page is there. */
export function unheardAt(reader: Page | null, best: Page | null): Page | null {
  if (!best || rank(best) !== RANK.unheard) return null;
  return reader && rank(reader) === RANK.unheard ? reader : best;
}

/** The page that would read a new reply: of those that ask for the voice, else of the older ones. */
export function pick(pages: Iterable<Page>, not?: Page): Page | null {
  const all = [...pages].filter((p) => p.ws && p.told);
  const asking = all.filter((p) => !p.old);
  return (asking.length ? asking : all).filter((p) => p !== not && !p.away)
    .sort((a, b) => rank(a) - rank(b) || Number(b.visible) - Number(a.visible) || b.inputAt - a.inputAt || b.order - a.order)[0] ?? null;
}

/** `reader` cannot sound and has not begun: a page he opened after it, no worse and not hidden, takes the reply, for that is where he looks. */
export const opensOver = (p: Page, reader: Page | null, has: Turn[]): boolean =>
  reader !== null && reader !== p && !reader.old && !reader.paused && rank(reader) === RANK.silent && rank(p) <= RANK.silent && (p.visible || !reader.visible)
  && has.length > 0 && !has.some((t) => t.started);

export const newTurn = (key: string, over: boolean, at: number, first = at): Turn => ({ key, page: null, kept: [], end: null, over, at, first, name: null, base: 0, sent: false, started: false, cut: false });

/** `t` is now read by `p`, from its first clip that is left. */
export function hand(t: Turn, p: Page): void {
  const from = t.kept[0]?.seq ?? 0;
  const middle = t.kept[0]?.turn !== undefined && (t.sent || t.early || from > 0);
  Object.assign(t, { page: p, name: middle ? `${t.key.split("~")[0]}~${crypto.randomUUID().slice(0, 8)}` : null, base: middle ? from : 0 });
}

/** The clip as the page that has the turn knows it. */
export function named(t: Turn, ev: VoiceEvent, again: boolean): VoiceEvent & { again?: true } {
  const known = again || t.base > 0 ? { ...ev, again: true as const } : ev;
  return t.name === null || ev.seq === undefined ? known : { ...known, turn: t.name, seq: ev.seq - t.base, ...(t.base ? { base: t.base } : {}) };
}

/** Clips a page says it has, as turns under their own names; not those `known` (another page has them, or they were heard). */
export function claimed(have: unknown, known: (id: string) => boolean, at: number): Turn[] {
  const out = new Map<string, Turn>();
  for (const c of Array.isArray(have) ? (have.slice(0, HAVE_MAX) as (Partial<VoiceEvent> | null)[]) : []) {
    if (typeof c?.id !== "string" || !CLIP_ID.test(c.id) || typeof c.text !== "string" || known(c.id)) continue;
    const turn = typeof c.turn === "string" && Number.isInteger(c.seq) ? c.turn : undefined;
    const base = Number.isInteger(c.base) ? c.base! : 0;
    const key = turn?.split("~")[0] ?? c.id;
    const t = out.get(turn ?? c.id) ?? { ...newTurn(key, turn === undefined, at, Number(c.at) || 0), sent: true, started: true, name: turn === undefined || turn === key ? null : turn, base };
    out.set(turn ?? c.id, t);
    t.kept.push({ type: "voice", id: c.id, text: c.text, at: Number(c.at) || 0, ...(typeof c.managerId === "string" ? { managerId: c.managerId } : {}), ...(typeof c.msgId === "string" ? { msgId: c.msgId } : {}), ...(turn === undefined ? {} : { turn: key, seq: c.seq! + base }) });
  }
  return [...out.values()];
}

/** What waits in `turns` of the same reply goes to the page's turn, in order; false when some of it comes before what the page has. */
export function join(turns: Map<string, Turn>, t: Turn): boolean {
  const ids = new Set(t.kept.map((k) => k.id));
  for (const o of turns.values()) if (!o.page) o.kept = o.kept.filter((k) => !ids.has(k.id));
  const same = turns.get(t.key);
  if (!same || same.page || same.cut) return true;
  const last = t.kept.at(-1)?.seq ?? 0;
  const fits = !same.kept.some((k) => (k.seq ?? 0) < last);
  t.kept = [...t.kept, ...same.kept].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  Object.assign(t, { end: same.end, over: same.over, first: Math.min(t.first, same.first) });
  turns.delete(t.key);
  return fits;
}

/** Forgets what is done with; a cut turn stays a while, so its late clips go nowhere. What waits goes only when there is too much of it:
 *  the oldest finished turn first. */
export function tidy(turns: Map<string, Turn>, open: (t: Turn) => boolean, maxBytes = KEPT_BYTES): void {
  for (const [key, t] of turns) if (!t.cut && t.kept.length === 0 && !open(t)) turns.delete(key);
  for (const [key, t] of turns) if (turns.size > TURNS_MAX && t.kept.length === 0) turns.delete(key);
  let bytes = 0;
  for (const t of turns.values()) for (const k of t.kept) bytes += sizeOf(k);
  while (bytes > maxBytes) {
    const [key, t] = [...turns].find(([, x]) => x.over && x.kept.length > 0) ?? [...turns].find(([, x]) => x.kept.length > 0)!;
    for (const k of t.kept) bytes -= sizeOf(k);
    turns.delete(key);
  }
}
const sizeOf = (ev: VoiceEvent) => CLIP_BYTES + 2 * ev.text.length;
