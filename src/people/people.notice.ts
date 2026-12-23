import type { ArrivalDeps } from "../host/review.notice.ts";
import { CHAT_RING, createBurst } from "../sounds/sounds.ring.ts";
import type { PeopleChange } from "./people.host.ts";
import type { PeopleChatEvent } from "./people.types.ts";

// What a change in the chat between people sets off on this computer: open pages are told to look again, and a new message plays the
// "chat" sound and, with no dashboard tab on screen, shows a system notice. Nothing here says who wrote or what: not the event, not
// the notice, not the log. Telegram is never told.

export const PEOPLE_NOTICE_TITLE = "New chat message";
/** Changes without a new message (a tick, a file going on) reach the pages at most this often. */
export const CHANGE_GAP_MS = 1_000;

/** The managers' message notices have the same rules (host/review.notice.ts), except that they also go to Telegram. */
export type PeopleNoticeDeps = Omit<ArrivalDeps, "telegram" | "emit"> & {
  emit: (e: PeopleChatEvent) => void;
  /** The owner is recording or in a spoken conversation: no sound then. */
  busy: () => boolean | Promise<boolean>;
};

export function peopleNotices(d: PeopleNoticeDeps): { hear: (c: PeopleChange) => void; dispose: () => void } {
  const now = d.now ?? Date.now;
  const told = new Set<string>();
  const sounds = d.burst ?? createBurst(), notices = createBurst();
  let saidAt = -Infinity, lastAt = 0;
  let later: ReturnType<typeof setTimeout> | undefined;

  const say = (sound: boolean) => {
    clearTimeout(later);
    later = undefined;
    saidAt = now();
    lastAt = Math.max(saidAt, lastAt + 1); // each event has its own time: the dashboard server tells repeats apart by it
    d.emit({ type: "peopleChat", sound, port: d.port, at: lastAt });
  };
  const once = (what: string, err: string) => {
    const line = `people chat: ${what}: ${err}`;
    if (!told.has(line)) told.add(line), d.log(line);
  };
  const report = (what: string, r: Promise<{ ok: true } | { ok: false; error: string }>) =>
    void r.then((v) => { if (!v.ok) once(what, v.error); }, (err: unknown) => once(what, err instanceof Error ? err.message : String(err)));

  /** Unknown counts as not busy: a state that can't be read must not silence every message. */
  async function isBusy(): Promise<boolean> {
    try {
      return await d.busy();
    } catch (err) {
      once("the conversation state is unreadable, notices go out as usual", err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  async function arrived(muted: boolean): Promise<void> {
    if (muted || d.asleep() || d.quiet()) return say(false);
    const sound = d.soundOn(CHAT_RING.event) && !(await isBusy());
    say(sound);
    if (sound && sounds.take(CHAT_RING.event, now())) report("the chat sound did not play", d.play(CHAT_RING));
    if (!d.tabVisible() && notices.take(CHAT_RING.event, now())) report("the system notice did not show", d.osNotify(PEOPLE_NOTICE_TITLE));
  }

  return {
    hear(c) {
      if (c.message) return void arrived(c.muted).catch((err: unknown) => { once("a notice failed", err instanceof Error ? err.message : String(err)); say(false); });
      if (now() - saidAt >= CHANGE_GAP_MS) return say(false);
      later ??= setTimeout(() => say(false), CHANGE_GAP_MS - (now() - saidAt));
      later.unref?.();
    },
    dispose: () => clearTimeout(later),
  };
}
