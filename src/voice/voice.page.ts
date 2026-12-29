// A spoken reply is announced to every open dashboard page, so each would read it aloud. This picks one page per reply turn: only that
// page is given the turn's clips, the others are told a clip is gone, which they skip. Pure: the caller gives the clock and the wait.

/** How long another page waits for the best one to take a clip before it takes over (the best one was closed). */
export const BEST_WAIT_MS = 800;
/** A turn that was fully fetched and then quiet this long is given out again: he may be at another page now. */
export const QUIET_MS = 30_000;
const PAGES_MAX = 16;
const TURNS_MAX = 32;
const CLIPS_MAX = 64;
const PAGE_ID = /^[\w-]{1,64}$/;

/** A page id as sent by a page; anything else counts as no id (an older page, which plays only while no page with an id can). */
export const pageId = (v: unknown): string | undefined => (typeof v === "string" && PAGE_ID.test(v) ? v : undefined);

export interface PageReport { page?: string; visible?: boolean; audio?: boolean; input?: boolean; talk?: boolean; gone?: boolean }
export interface AnnouncedClip { id: string; turn?: string; managerId?: string; end?: boolean; stop?: boolean }

interface Page { talk: boolean; audio: boolean; visible: boolean; inputAt: number }
interface Turn { reader?: string; fetchedAt: number; clips: Set<string>; unfetched: Set<string> }

/** Talking before able to play, before on screen, before used last. */
const better = (a: Page, b: Page): boolean =>
  (Number(a.talk) - Number(b.talk) || Number(a.audio) - Number(b.audio) || Number(a.visible) - Number(b.visible) || a.inputAt - b.inputAt) > 0;

export function createPageArbiter(d: { now: () => number; wait: (ms: number) => Promise<unknown> }) {
  const pages = new Map<string, Page>();
  const turns = new Map<string, Turn>();

  const release = (page: string) => { for (const t of turns.values()) if (t.reader === page) t.reader = undefined; };

  function best(): string | undefined {
    let top: [string, Page] | undefined;
    for (const e of pages) if (!top || better(e[1], top[1])) top = e;
    return top?.[0];
  }

  function announced(ev: AnnouncedClip): void {
    if (ev.end || ev.stop) return; // no audio: nothing to fetch
    const key = ev.turn !== undefined ? `t:${ev.turn}` : `m:${ev.managerId ?? ""}`;
    const t = turns.get(key) ?? { fetchedAt: d.now(), clips: new Set<string>(), unfetched: new Set<string>() };
    turns.delete(key);
    turns.set(key, t);
    if (turns.size > TURNS_MAX) turns.delete(turns.keys().next().value!);
    // Clips still unfetched mean the reader has paused: it keeps the turn.
    if (t.unfetched.size === 0 && d.now() - t.fetchedAt > QUIET_MS) t.reader = undefined;
    t.clips.add(ev.id);
    t.unfetched.add(ev.id);
    if (t.clips.size > CLIPS_MAX) {
      const oldest = t.clips.values().next().value!;
      t.clips.delete(oldest);
      t.unfetched.delete(oldest);
    }
  }

  function seen(r: PageReport): void {
    const page = pageId(r.page);
    if (!page) return;
    const old = pages.get(page);
    pages.delete(page);
    if (r.gone) return release(page);
    pages.set(page, { talk: r.talk === true, audio: r.audio === true, visible: r.visible === true, inputAt: r.input ? d.now() : (old?.inputAt ?? 0) });
    if (pages.size > PAGES_MAX) {
      const oldest = pages.keys().next().value!;
      pages.delete(oldest);
      release(oldest);
    }
    if (!r.audio) release(page); // it can no longer play: the next clip goes to a page that can
  }

  async function mayPlay(clipId: string, asking?: string): Promise<boolean> {
    const t = [...turns.values()].find((x) => x.clips.has(clipId));
    if (!t) return true; // a preview or a test clip, never announced
    const page = pageId(asking);
    // An old page still open after an update: beside a page that can play, or one already reading, it would be a second voice.
    if (!page) {
      if (t.reader || [...pages.values()].some((p) => p.audio)) return false;
    } else if (!t.reader) {
      const top = best();
      if (top !== undefined && top !== page) {
        await d.wait(BEST_WAIT_MS);
        if (!t.reader) pages.delete(top); // it did not ask: closed without saying so (a live one reports again)
      }
      t.reader ??= page;
    }
    if (t.reader !== page) return false;
    t.unfetched.delete(clipId);
    t.fetchedAt = d.now();
    return true;
  }

  return { announced, seen, mayPlay };
}

export type PageArbiter = ReturnType<typeof createPageArbiter>;

interface VoiceHandlers {
  "voice.seen"?: (a: PageReport) => Promise<Record<string, never>>;
  "voice.clip"?: (a: { id: string; page?: string }) => Promise<string | null>;
}

/** The host's two page verbs with the arbiter in front; `seen` is the (already wrapped) report handler, `clip` the voice's own. */
export function pageVerbs(arbiter: PageArbiter, seen: VoiceHandlers["voice.seen"], clip: VoiceHandlers["voice.clip"]): VoiceHandlers {
  return {
    ...(seen ? { "voice.seen": (a) => (arbiter.seen(a ?? {}), seen(a)) } : {}),
    ...(clip ? { "voice.clip": async (a) => ((await arbiter.mayPlay(a?.id, a?.page)) ? clip(a) : null) } : {}),
  };
}
