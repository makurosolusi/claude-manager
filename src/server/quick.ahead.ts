import type { QuickFacts, QuickScreen } from "../voice/quick.words.ts";
import { errorText } from "./desktop.deps.ts";
import type { SeenScreen } from "./quick.steps.ts";
import type { QuickTurnsDeps } from "./quick.turns.ts";

// What the session must know before it answers, read ahead while he still speaks: the manager's facts and the Mac's screen.

const AHEAD_MS = 2_000, SCREEN_FRESH_MS = 5_000, SCREEN_LAST_MS = 60_000, READ_MAX_MS = 800;

export function createQuickAhead(d: Pick<QuickTurnsDeps, "steps" | "facts" | "now" | "after" | "log">) {
  let facts: { managerId: string; at: number; got: Promise<QuickFacts | null> } | null = null;
  let last: { at: number; screen: SeenScreen } | null = null;
  let looking: Promise<void> | null = null, lookedAt = -Infinity;
  /** Goes up when an order moved the Mac: a look begun before that is not true any more. */
  let age = 0;

  /** `late` when the work takes longer than `READ_MAX_MS`. */
  function soon<T>(work: Promise<T>, late: T): Promise<T> {
    return new Promise((resolve) => {
      const off = d.after(READ_MAX_MS, () => resolve(late));
      void work.then((v) => (off(), resolve(v)));
    });
  }

  function factsOf(managerId: string): Promise<QuickFacts | null> {
    if (facts?.managerId === managerId && d.now() - facts.at < AHEAD_MS) return facts.got;
    const got = d.facts(managerId).catch((err) => (d.log(`quick turns: facts of ${managerId}: ${errorText(err)}`), null));
    facts = { managerId, at: d.now(), got };
    return got;
  }

  function look(): Promise<void> {
    if (looking) return looking;
    lookedAt = d.now();
    const mine = age;
    return (looking = d.steps.look().then((screen) => {
      looking = null;
      if (screen && screen !== "gone" && mine === age) last = { at: d.now(), screen };
    }));
  }

  async function screen(): Promise<QuickScreen | null> {
    if (last?.screen.behind) last = null; // what he speaks about is in front
    if (!last || d.now() - last.at > SCREEN_FRESH_MS) await soon(look(), undefined);
    return last && d.now() - last.at < SCREEN_LAST_MS ? last.screen : null;
  }

  /** The program's window, whatever is in front. */
  async function inside(app: string): Promise<SeenScreen | "gone" | null> {
    if (last?.screen.app === app && d.now() - last.at <= SCREEN_FRESH_MS) return last.screen;
    return soon(d.steps.look(app), null);
  }

  return {
    /** He begins to speak. */
    begin(managerId: string, canLook: boolean): void {
      void factsOf(managerId);
      if (canLook && d.now() - lookedAt >= AHEAD_MS) void look();
    },
    read: (managerId: string): Promise<[QuickFacts | null, QuickScreen | null]> => Promise.all([soon(factsOf(managerId), null), screen()]),
    /** For typed words: `app` is the program he works in. Without one there is no look: it would hold the Mac under his hand. */
    readTyped: (managerId: string, app: string | null): Promise<[QuickFacts | null, SeenScreen | "gone" | null]> =>
      Promise.all([soon(factsOf(managerId), null), app === null ? null : inside(app)]),
    /** What is in front now. */
    async front(): Promise<SeenScreen | null> {
      const from = d.now();
      if (last?.screen.behind) last = null;
      await soon(look(), undefined);
      return last && last.at >= from ? last.screen : null;
    },
    /** The Mac was moved; `after` is how it looks now, if known. */
    moved(after: SeenScreen | null): void {
      age++;
      last = after && { at: d.now(), screen: after };
      lookedAt = -Infinity;
    },
    forget(): void {
      facts = last = null;
    },
  };
}
