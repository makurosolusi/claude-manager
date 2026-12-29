// The arithmetic of the voice lease (docs/plans/one-voice-lease-t2345.md), used by the dashboard server and by every page: a page makes
// sound only while its lease runs, counted on its own clock from the moment it asked; the server gives the voice to another page only when
// the last lease it granted must have run out. No clock and no socket in here: the caller gives the time.

export interface LeaseTimes {
  /** A lease while another page can speak too, and while none can (a short break in the line is then not heard). */
  many: number;
  alone: number;
  /** The server waits this much longer than the lease it granted. */
  margin: number;
}
export const LEASE: LeaseTimes = { many: 3000, alone: 15_000, margin: 500 };
/** A page asks this often while it holds a reply. */
export const LEASE_ASK_MS = 1000;
/** A hidden page's timers run up to this late, so it falls silent this much sooner. */
export const LEASE_LATE_MS = 1000;

/** On the page's clock: its lease from the question it asked at `askedAt`. */
export const leaseEnd = (askedAt: number, ms: number): number => askedAt + ms;
/** On the page's clock: when it must fall silent. */
export const silentAt = (end: number, hidden: boolean): number => end - (hidden ? LEASE_LATE_MS : 0);
/** On the server's clock: until when nobody else may speak. */
export const heldUntil = (now: number, ms: number, t: LeaseTimes = LEASE): number => now + ms + t.margin;
/** The server just started and cannot know what an earlier one granted. */
export const startUntil = (now: number, t: LeaseTimes = LEASE): number => heldUntil(now, t.alone, t);

export interface Hold<P> { by: P | null; until: number }
export const mayHave = <P>(h: Hold<P>, p: P, now: number): boolean => h.by === p || now >= h.until;

const OLD_CHAR_MS = 100;
const OLD_CLIP_MS = 1000;
const OLD_LINE_MS = 5000;
/** Until when a page of an earlier build, which never asks or says it is done, may be busy once it also gets `text`: slow speech, a slow line. */
export function oldUntil<P>(h: Hold<P>, p: P, text: string, now: number): number {
  const from = h.by === p && h.until > now ? h.until : now + OLD_LINE_MS;
  return from + OLD_CLIP_MS + text.length * OLD_CHAR_MS;
}
