import { HelperError } from "../desktop/desktop.client.ts";
import { protectedApp } from "../desktop/desktop.gate.ts";
import { mayDrop, type Opened, plan } from "../desktop/desktop.opened.ts";
import type { Agent, Snap } from "../desktop/desktop.types.ts";
import { type BrokerDeps, errorText } from "./desktop.deps.ts";
import { createRecord, FORGOT_MS, quoted, type RecordHost } from "./desktop.record.ts";
import { createReuse } from "./desktop.reuse.ts";
import { CLOSE_TOO, leftNote, type Undecided, undecidedText } from "./desktop.say.ts";
import { pinned, type Turn } from "./desktop.step.ts";

// Closes what an agent opened (docs/plans/desktop-reuse-tidy-2026-12.md, brief 2). A missing fact closes nothing: a window left open
// is a smaller fault than a window of the owner closed. No program is ever ended. The owner is never asked, and his hand ends it at once.

/** While the Mac is in use what an agent forgot is tried again. */
const AGAIN_MS = 60_000, AGAIN_MAX = 10;
const SETTLE_MS = 1_000;
/** The buttons that drop the text of a window that closes, and those beside them when the question is the one about saving. */
const DISCARD: readonly string[] = ["Delete", "Don't Save", "Don’t Save", "Hapus", "Jangan Simpan"];
const SAVE: readonly string[] = ["Save", "Save…", "Simpan", "Simpan…"];
const CANCEL: readonly string[] = ["Cancel", "Batal"];

export interface TidyHost extends RecordHost {
  deps: RecordHost["deps"] & Pick<BrokerDeps, "tell">;
  /** Tidies up for an agent that did not release. Without effect while that is not possible. */
  late(agent: Agent): Promise<void>;
}
export interface Report { closed: Record<Opened["kind"], number>; left: string[] }
export const newReport = (): Report => ({ closed: { window: 0, tab: 0 }, left: [] });
type End = "gone" | "closed" | "front" | "kept";

export type Tidy = ReturnType<typeof createTidy>;

export function createTidy(host: TidyHost) {
  const record = createRecord(host);
  const { opened, open, whole, counted, look, find, top, handNow, check } = record;
  const reuse = createReuse(host, record);
  /** The window that is being closed now, when its text may go with it. */
  let dropping: Opened | null = null;
  /** These asked before closing, and nobody saw the question go. `asked`: as in `buttons`, while it stood; null: not known. */
  const standing = new WeakMap<Opened, { asks: string; asked: number | null }>();
  const timers = new Map<string, () => void>();

  const isGone = (turn: Turn): Promise<boolean> => host.request("front", pinned(turn)).then(() => false, (err) => err instanceof HelperError && err.code === "changed");
  /** What was sent has its effect. */
  const calm = (pin: Turn) => host.request("settle", { max: SETTLE_MS, ...pinned(pin) }).catch(() => {}); // a window that closed has nothing to settle; the look tells
  const closed = async (pin: Turn): Promise<boolean> => (await calm(pin), isGone(pin));
  /** What a release may do with it, by what is known now. */
  const planFor = (e: Opened, { bundleId, app }: Pick<Opened, "bundleId" | "app">, frontId: number | null, close: boolean) =>
    plan({ ...whole(e), made: e.made && counted(e) }, { frontId, titles: [{ id: e.windowId, title: e.title }], protectedApp: protectedApp(bundleId, app) }, close);
  const click = (pin: Turn, at: { ref: number; snap: string }, tidy: true | "discard" = true) => host.act(pin, { verb: "click", snap: at.snap, at: { ref: at.ref } }, { tidy });
  const press = (pin: Turn, keys: string) => host.act(pin, { verb: "key", snap: "", keys }, { relook: true, tidy: true });

  /** Closes what this agent opened, as far as `plan` allows. The agent holds the Mac meanwhile. */
  async function run({ agent, was, gone }: Turn, close: boolean, report: Report): Promise<void> {
    const bare: Turn = { agent, was, gone };
    const stopped = () => gone() || host.recheck(bare) !== null;
    opened.sample(top(), !check() || handNow());
    if (stopped()) return;
    const front = await look(bare);
    if (!front) return;
    const todo = opened.of(agent.id).filter((e) => (close ? !earlier(e) : !e.told)).sort((a, b) => Number(a.kind === "tab") - Number(b.kind === "tab"));
    for (const e of todo) {
      if (stopped()) break;
      const pin: Turn = { ...bare, pid: e.pid, app: e.app, behind: { pid: e.pid, windowId: e.windowId } };
      const end = await closeOne(e, pin, front.windowId, close);
      if (end === "gone" || end === "closed") {
        opened.drop(e);
        if (end === "closed") report.closed[e.kind]++;
      } else if (!stopped()) {
        e.told = true;
        if (close) e.decided = true;
        if (close || !undecided(e)) report.left.push(left(e, end === "front", close));
      }
    }
    const now = top();
    if (now !== null && !handNow()) opened.titled(now, ""); // what our closing brought to the front was not brought there by him
  }

  async function closeOne(e: Opened, pin: Turn, frontId: number, close: boolean): Promise<End> {
    const now = await look(pin);
    if (!now) return (await isGone(pin)) ? "gone" : "kept";
    if (now.pid !== e.pid || now.windowId !== e.windowId) return "kept";
    if (standing.has(e)) await wentAway(e, pin); // it may have been answered since
    const active = e.kind === "window" || (e.title !== "" && now.title === e.title);
    const tab = e.kind === "window" ? null : e.title ? await find(pin, { name: e.title, kind: "tab" }) : "unsure";
    if (tab === "none" && !active) return "gone"; // it shows another page by now, or is closed: nobody can tell, so it is left alone
    if (e.kind === "window") e.title = now.title;
    const inFront = active && frontId === e.windowId;
    const what = planFor(e, now, inFront ? frontId : null, close);
    if (what === "keep") return inFront ? "front" : "kept";
    if (tab) return typeof tab === "object" ? closeTab(e, pin, tab, active ? null : now.title) : "kept";
    dropping = what === "discard" ? e : null;
    const r = await host.act(pin, { verb: "window", snap: "", op: "close" }, { relook: true, tidy: true });
    if (!r.ok) return "kept";
    if (r.asks && !(what === "discard" && (await discard(e, pin, r.asks)))) return (await takeBack(e, pin, r.asks)) || !(await isGone(pin)) ? "kept" : "closed";
    return (await closed(pin)) ? "closed" : "kept";
  }

  /** The buttons of the whole window. `asked`: how many of them have a name that stands in the question. Null: not all were seen. */
  async function buttons(pin: Turn, asks: string) {
    const got = await host.request<{ snap: Snap; partly?: boolean }>("see", { image: false, ...pinned(pin) }).catch(() => null); // not seen is not proven
    if (!got || got.partly) return null;
    const { id, nodes } = got.snap, all = nodes.filter((n) => n.role === "AXButton");
    const inIt = (n: { name: string }) => asks.includes(JSON.stringify(n.name.trim()));
    const only = (names: readonly string[]) => {
      const [one, more] = all.filter((n) => names.includes(n.name.trim()));
      return one && !more ? { ref: one.ref, snap: id, inIt: inIt(one) } : null;
    };
    return { id, only, asked: all.filter(inIt).length, areas: nodes.filter((n) => n.role === "AXTextArea").length };
  }

  /**
   * Only in the question about saving. A look does not say what belongs to it, so the whole window must hold exactly one button of each kind,
   * and one that no step of the agent made still the one text area that was seen to be empty.
   */
  async function discard(e: Opened, pin: Turn, asks: string): Promise<boolean> {
    standing.set(e, { asks, asked: null });
    const got = await buttons(pin, asks), button = got?.only(DISCARD);
    if (!got || !button?.inIt || !got.only(SAVE) || !got.only(CANCEL) || (!e.made && got.areas !== 1)) return false;
    host.found(pin, got.id);
    return (await click(pin, button, "discard")).ok;
  }

  /** Takes the question back, so that none stays on the screen; true: it was seen to go. The helper sends no esc to a question behind other windows, so its own button goes first. */
  async function takeBack(e: Opened, pin: Turn, asks: string): Promise<boolean> {
    standing.set(e, { asks, asked: null });
    const was = await buttons(pin, asks), cancel = was?.only(CANCEL);
    standing.set(e, { asks, asked: was?.asked ?? null });
    if (was && cancel?.inIt) {
      host.found(pin, was.id);
      await click(pin, cancel);
    } else await press(pin, "esc");
    await calm(pin);
    return wentAway(e, pin);
  }
  /** Looks whether the question that stood in this window is gone. */
  async function wentAway(e: Opened, pin: Turn): Promise<boolean> {
    const { asks, asked } = standing.get(e)!, now = await buttons(pin, asks);
    return !!now && (asked === null ? now.asked === 0 : now.asked < asked) && standing.delete(e);
  }

  /** `former`: the title of the tab that is in front now, when that is another one. */
  async function closeTab(e: Opened, pin: Turn, tab: { ref: number; snap: string }, former: string | null): Promise<End> {
    // cmd+w goes to the program's own main window, whichever window is meant.
    const isMain = async () => (await look({ ...pin, behind: e.app }))?.windowId === e.windowId;
    if (!(await isMain())) return "kept";
    if (former !== null && !(await click(pin, tab)).ok) return "kept";
    let end: End = "kept";
    if ((await look(pin))?.title === e.title && (await isMain())) { // again: a pop-up may have come since
      const r = await press(pin, "cmd+w");
      if (r.ok && r.asks) await takeBack(e, pin, r.asks);
      else if (r.ok && ((await closed(pin)) || (await find(pin, { name: e.title, kind: "tab" })) === "none")) end = "closed";
    }
    const back = former ? await find(pin, { name: former, kind: "tab" }) : "none";
    if (typeof back === "object") await click(pin, back);
    return end;
  }

  const nameOf = ({ title, kind }: Opened): string => (title ? quoted(title) : `a ${kind}`);
  function left(e: Opened, inFront: boolean, close: boolean): string {
    const { kind, app, his, wrote } = whole(e);
    const more = his ? ", the owner or another agent may have used it."
      : close && earlier(e) ? ", with text you typed before your last release. If the owner does not want it, close it by itself."
      : close && wrote && kind === "window" && planFor(e, e, null, true) !== "discard" ? ". It may also hold text of the owner, so nothing in it is dropped."
      : !close && inFront ? `, in front. If the owner did not ask for it: ${CLOSE_TOO}` : ".";
    return `Left open: ${nameOf(e)} in ${app}${more}${standing.has(e) ? " Its question before closing may still be on the screen: look, and cancel it." : ""}`;
  }

  /** Text of the agent stands there, nobody else used it, and the agent has not said what becomes of it. */
  function undecided(e: Opened): boolean {
    const { wrote, his } = whole(e);
    return wrote && !his && !e.decided;
  }
  /** Its text is of the work before the last release: `release --close` leaves it. */
  const earlier = (e: Opened): boolean => e.past === "before" && whole(e).wrote;
  /** Those of this agent that are still on the Mac. */
  function still(agent: string): Opened[] {
    const all = host.deps.windows(false);
    return opened.of(agent).filter((e) => !all || all.some((w) => w.id === e.windowId));
  }
  /** A tab in a window that is named itself is not named again. */
  const toName = (all: Opened[]): Undecided[] =>
    all.filter((e) => e.kind === "window" || !all.some((o) => o.kind === "window" && o.windowId === e.windowId)).map((e) => ({ name: nameOf(e), kind: e.kind, app: e.app }));

  /** What the agent reads after its release, also of what there was no time for. */
  function words(agent: string, report: Report, close: boolean): { lines: string[]; undecided: boolean } {
    const { window, tab } = report.closed;
    const counts = ([["window", window], ["tab", tab]] as const).filter(([, n]) => n > 0).map(([what, n]) => `${n} ${what}${n > 1 ? "s" : ""}`);
    const now = still(agent), ask = close ? [] : now.filter(undecided);
    const rest = now.filter((e) => !ask.includes(e) && (!e.told || undecided(e)));
    const lines = [...(ask.length ? [undecidedText(toName(ask))] : []), ...(counts.length ? [`Closed ${counts.join(" and ")} you had opened.`] : []), ...report.left, ...rest.map((e) => left(e, false, true))];
    if (close) for (const e of rest.filter(earlier)) e.told = e.decided = true; // named once
    return { undecided: ask.length > 0, lines };
  }

  const unnoted = (agent: string) => still(agent).filter((e) => undecided(e) && !e.noted);
  /** Reminds its chat of the text nobody decided about, once for each window. It needs no free Mac. */
  function note(agent: string) {
    const all = unnoted(agent);
    if (!all.length) return;
    try {
      host.deps.tell(agent, leftNote(toName(all)));
      all.forEach((e) => (e.noted = true));
    } catch (err) {
      console.error(`desktop: tell ${agent} what it left open: ${errorText(err)}`); // tried again with the next round
    }
  }

  /** The agent is still at work: what it opened stays for as long again. */
  function renew(agent: Agent, ms = FORGOT_MS, tries = 0) {
    timers.get(agent.id)?.();
    timers.delete(agent.id);
    const ask = unnoted(agent.id).length > 0;
    if (!ask && !open(agent.id).length) return;
    if (ask && !tries) record.undecided();
    timers.set(agent.id, host.deps.after(ms, async () => {
      timers.delete(agent.id);
      if (open(agent.id).length) await host.late(agent).catch((err) => console.error(`desktop: tidy up after ${agent.id}: ${errorText(err)}`));
      if (timers.has(agent.id)) return; // it called again
      note(agent.id);
      if (tries < AGAIN_MAX) return renew(agent, AGAIN_MS, tries + 1);
      opened.of(agent.id).filter((e) => !undecided(e)).forEach((e) => opened.drop(e));
    }));
  }

  const { begin, before, after, ran, came, hand, loosen, acted, keeps } = record;
  return {
    begin, before, after, ran, came, hand, loosen, acted, keeps, run, words, renew,
    /** Directly before a step, once its window is the one at work. */
    reuse: async (...[job, step, ahead]: Parameters<typeof reuse>) => (await record.blank(job, step), reuse(job, step, ahead)),
    /** The list of this job is over. */
    end: async (job: Parameters<typeof record.end>[0]) => (await record.end(job), renew(job.turn.agent)),
    has: (agent: string, close: boolean) => opened.of(agent).some((e) => close || !e.told),
    /** A release of its own that decides nothing names these. */
    named: (agent: string) => opened.of(agent).filter(undecided).forEach((e) => (e.past = "named")),
    /** The owner asked for what it opened: it is no longer the agent's, and nothing more is said about it. */
    keep: (agent: string) => opened.of(agent).forEach((e) => opened.drop(e)),
    /** The only question a tidy may answer itself: it drops text, and everything speaks for that. */
    mayDiscard({ agent, pid, behind }: Turn, button: string): boolean {
      if (typeof behind !== "object" || behind.pid !== pid || !DISCARD.includes(button)) return false;
      const e = opened.of(agent.id).find((o) => o.kind === "window" && o.windowId === behind.windowId && o.pid === pid);
      return !!e && e === dropping && mayDrop(whole(e));
    },
    /** After a Stop, or turned off: nothing more is done. */
    clear() {
      record.clear();
      timers.forEach((off) => off());
      timers.clear();
    },
  };
}
