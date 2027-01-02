import { isBlank, opener, siteAhead } from "../desktop/desktop.opened.ts";
import type { Step } from "../desktop/desktop.types.ts";
import { CLOSE_TOO, type createRecord, isBrowser, KEEP_IT, quoted, type RecordHost, VOICE } from "./desktop.record.ts";
import { refusal } from "./desktop.say.ts";
import type { Job, Stepped } from "./desktop.step.ts";

// Uses the tab or window that is open instead of opening another (docs/plans/desktop-reuse-tidy-2026-12.md, B2).

/** Windows with its own text an agent may leave in one program. */
const TYPED_MAX = 3;

export function createReuse(host: RecordHost, { opened, whole, note, look, find }: ReturnType<typeof createRecord>) {
  /** Before a step that opens a tab or window. done: it is not needed; send: this instead; null: as written. */
  return async function reuse(job: Job, step: Step, ahead: Step[]): Promise<{ done: Stepped } | { send: Extract<Step, { do: "act" }>; note: string } | null> {
    if (step.do !== "act" || !job.bound || (step.act.verb === "key" && (step.act.times ?? 1) > 1)) return null;
    const makes = opener(step.act);
    if (!makes) return null;
    const { turn, book } = job, { agent } = turn;
    note(job);
    const now = await look(turn);
    if (!now || now.pid !== turn.pid || host.recheck(turn)) return null;
    const instead = <T>(r: T): T => (book && (book.reused = true), r);
    if (makes === "tab") {
      if (!isBrowser(now.bundleId)) return null;
      const site = siteAhead(ahead);
      const tab = site ? await find(turn, { name: site, kind: "tab" }) : "none";
      if (typeof tab === "object") {
        const r = await host.act(turn, { verb: "click", snap: tab.snap, at: { ref: tab.ref } });
        if (r.ok) {
          job.stirred = true;
          job.skip = 2;
          return instead({ done: { note: `the tab ${quoted(tab.name)} was already open and is used; no new tab` } });
        }
        if ("held" in r || r.began) return instead({ done: { why: r } });
      }
      if (agent.id === VOICE || !isBlank(now.title)) return null;
      return instead({ send: { ...step, act: { verb: "key", keys: "cmd+l" } }, note: "this page was empty and is used; no new tab" });
    }
    const mine = opened.of(agent.id).filter((e) => e.kind === "window" && e.pid === now.pid).map(whole).filter((e) => !e.his);
    // Not the one its program started with: that may hold what the owner never saved.
    if (isBlank(now.title) && mine.some((e) => e.windowId === now.windowId && !e.wrote && !e.start)) return instead({ done: { note: "the window you opened is still empty and is used; no new window" } });
    const all = host.deps.windows(false);
    const typed = mine.filter((e) => e.wrote && all?.some((w) => w.id === e.windowId)).length;
    if (typed < TYPED_MAX) return null;
    return instead({ done: { why: { ...refusal("bad-input"), message: `You left ${typed} windows with your text open in ${now.app}. Work in one of them, close them with "${CLOSE_TOO}", or, when the owner asked for them, say "${KEEP_IT}". Nothing was sent.` } } });
  };
}
