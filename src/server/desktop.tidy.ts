import { HelperError } from "../desktop/desktop.client.ts";
import { protectedApp } from "../desktop/desktop.gate.ts";
import { type Opened, plan } from "../desktop/desktop.opened.ts";
import type { Agent } from "../desktop/desktop.types.ts";
import { errorText } from "./desktop.deps.ts";
import { CLOSE_TOO, createRecord, quoted, type RecordHost } from "./desktop.record.ts";
import { pinned, type Turn } from "./desktop.step.ts";

// Closes what an agent opened (docs/plans/desktop-reuse-tidy-2026-12.md, brief 2). A missing fact closes nothing: a window left open
// is a smaller fault than a window of the owner closed. The owner is never asked, and his hand ends it at once.

/** So long after an agent's last call what it left is closed for it; while the Mac is in use that is tried again. */
const FORGOT_MS = 600_000, AGAIN_MS = 60_000, AGAIN_MAX = 10;
const SETTLE_MS = 1_000;
/** The buttons that drop the text of a window that closes. */
const DISCARD: readonly string[] = ["Delete", "Don't Save", "Don’t Save", "Hapus", "Jangan Simpan"];
const ORDER: Opened["kind"][] = ["window", "tab", "app"];

export interface TidyHost extends RecordHost {
  /** Tidies up for an agent that did not release. Without effect while that is not possible. */
  late(agent: Agent): Promise<void>;
}
export interface Report { closed: Record<Opened["kind"], number>; left: string[] }
export const newReport = (): Report => ({ closed: { window: 0, tab: 0, app: 0 }, left: [] });
type End = "gone" | "closed" | "front" | "kept";

export type Tidy = ReturnType<typeof createTidy>;

export function createTidy(host: TidyHost) {
  const record = createRecord(host);
  const { opened, open, whole, look, find, top, handNow } = record;
  const timers = new Map<string, () => void>();

  const isGone = (turn: Turn): Promise<boolean> => host.request("front", pinned(turn)).then(() => false, (err) => err instanceof HelperError && err.code === "changed");
  /** The window is gone, after what was sent had its effect. */
  async function closed(pin: Turn): Promise<boolean> {
    await host.request("settle", { max: SETTLE_MS, ...pinned(pin) }).catch(() => {}); // a window that closed has nothing to settle; the look tells
    return isGone(pin);
  }
  const click = (pin: Turn, at: { ref: number; snap: string }, tidy: true | "discard" = true) => host.act(pin, { verb: "click", snap: at.snap, at: { ref: at.ref } }, { tidy });
  const press = (pin: Turn, keys: string) => host.act(pin, { verb: "key", snap: "", keys }, { relook: true, tidy: true });

  /** Closes what this agent opened, as far as `plan` allows. The agent holds the Mac meanwhile. */
  async function run({ agent, was, gone }: Turn, close: boolean, report: Report): Promise<void> {
    const bare: Turn = { agent, was, gone };
    const stopped = () => gone() || host.recheck(bare) !== null;
    opened.sample(top(), handNow());
    if (stopped()) return;
    const front = await look(bare);
    if (!front) return;
    const todo = opened.of(agent.id).filter((e) => close || !e.told).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    for (const e of todo) {
      if (stopped()) break;
      const pin: Turn = { ...bare, pid: e.pid, app: e.app, behind: e.kind === "app" ? e.app : { pid: e.pid, windowId: e.windowId } };
      const end = await (e.kind === "app" ? endApp(e, pin) : closeOne(e, pin, front.windowId, close));
      if (end === "gone" || end === "closed") {
        opened.drop(e);
        if (end === "closed") report.closed[e.kind]++;
      } else if (!stopped()) {
        e.told = true;
        if (e.kind !== "app") report.left.push(left(whole(e), end === "front", close));
      }
    }
    const now = top();
    if (now !== null && !handNow()) opened.titled(now, ""); // what our closing brought to the front was not brought there by him
  }

  async function closeOne(e: Opened, pin: Turn, frontId: number, close: boolean): Promise<End> {
    const now = await look(pin);
    if (!now) return (await isGone(pin)) ? "gone" : "kept";
    if (now.pid !== e.pid || now.windowId !== e.windowId) return "kept";
    const active = e.kind === "window" || (e.title !== "" && now.title === e.title);
    const tab = e.kind === "window" ? null : e.title ? await find(pin, { name: e.title, kind: "tab" }) : "unsure";
    if (tab === "none" && !active) return "gone"; // it shows another page by now, or is closed: nobody can tell, so it is left alone
    if (e.kind === "window") e.title = now.title;
    const inFront = active && frontId === e.windowId;
    const what = plan(whole(e), { frontId: inFront ? frontId : null, titles: [{ id: e.windowId, title: e.title }], protectedApp: protectedApp(now.bundleId, now.app) }, close);
    if (what === "keep") return inFront ? "front" : "kept";
    if (tab) return typeof tab === "object" ? closeTab(e, pin, tab, active ? null : now.title) : "kept";
    const r = await host.act(pin, { verb: "window", snap: "", op: "close" }, { relook: true, tidy: true });
    if (!r.ok) return "kept";
    if (r.asks && !(what === "discard" && (await discard(pin)))) {
      await press(pin, "esc");
      return "kept";
    }
    return (await closed(pin)) ? "closed" : "kept";
  }

  async function discard(pin: Turn): Promise<boolean> {
    for (const name of DISCARD) {
      const button = await find(pin, { name, kind: "button" });
      if (typeof button === "object") return (await click(pin, button, "discard")).ok;
    }
    return false;
  }

  /** `former`: the title of the tab that is in front now, when that is another one. */
  async function closeTab(e: Opened, pin: Turn, tab: { ref: number; snap: string }, former: string | null): Promise<End> {
    // cmd+w goes to the program's own main window, whichever window is meant.
    if ((await look({ ...pin, behind: e.app }))?.windowId !== e.windowId) return "kept";
    if (former !== null && !(await click(pin, tab)).ok) return "kept";
    let end: End = "kept";
    if ((await look(pin))?.title === e.title) {
      const r = await press(pin, "cmd+w");
      if (r.ok && r.asks) await press(pin, "esc");
      else if (r.ok && ((await closed(pin)) || (await find(pin, { name: e.title, kind: "tab" })) === "none")) end = "closed";
    }
    const back = former ? await find(pin, { name: former, kind: "tab" }) : "none";
    if (typeof back === "object") await click(pin, back);
    return end;
  }

  /** Only once the helper says that no window of it is left. */
  async function endApp(e: Opened, pin: Turn): Promise<End> {
    if (plan(e, { frontId: null, titles: [], protectedApp: protectedApp(e.bundleId, e.app) }, false) !== "close") return "kept";
    const empty = await host.request("front", pinned(pin)).then(() => false, (err) => err instanceof HelperError && err.code === "bad-input" && /" has no window on the screen\./.test(err.message));
    return empty && !host.recheck({ ...pin, behind: undefined }) && host.deps.endApp(e.pid, e.bundleId) ? "closed" : "kept";
  }

  function left({ kind, title, app, his, wrote }: Opened, inFront: boolean, close: boolean): string {
    const more = his ? ", the owner used it." : close ? "." : wrote ? `, with text you typed. If it was only a test: ${CLOSE_TOO}` : inFront ? `, in front. If the owner did not ask for it: ${CLOSE_TOO}` : ".";
    return `Left open: ${title ? quoted(title) : `a ${kind}`} in ${app}${more}`;
  }
  /** What the agent reads after its release, also of what there was no time for. */
  function words(agent: string, report: Report): string[] {
    const { window, tab, app } = report.closed;
    const counts = ([["window", window], ["tab", tab], ["program", app]] as const).filter(([, n]) => n > 0).map(([what, n]) => `${n} ${what}${n > 1 ? "s" : ""}`);
    const last = counts.pop();
    const undone = open(agent).filter((e) => e.kind !== "app").map((e) => left(whole(e), false, true));
    return [...(last ? [`Closed ${counts.length ? `${counts.join(", ")} and ` : ""}${last} you had opened.`] : []), ...report.left, ...undone];
  }

  /** The agent is still at work: what it opened stays for as long again. */
  function renew(agent: Agent, ms = FORGOT_MS, tries = 0) {
    timers.get(agent.id)?.();
    timers.delete(agent.id);
    if (!open(agent.id).length) return;
    timers.set(agent.id, host.deps.after(ms, async () => {
      timers.delete(agent.id);
      await host.late(agent).catch((err) => console.error(`desktop: tidy up after ${agent.id}: ${errorText(err)}`));
      if (timers.has(agent.id)) return; // it called again
      if (tries < AGAIN_MAX) return renew(agent, AGAIN_MS, tries + 1);
      opened.of(agent.id).forEach((e) => opened.drop(e));
    }));
  }

  const { begin, before, after, ran, came, reuse, hand, loosen } = record;
  return {
    begin, before, after, ran, came, reuse, hand, loosen, run, words, renew,
    /** The list of this job is over. */
    end: async (job: Parameters<typeof record.end>[0]) => (await record.end(job), renew(job.turn.agent)),
    has: (agent: string, close: boolean) => opened.of(agent).some((e) => close || !e.told),
    /** The only question a tidy may answer itself: it drops text this agent typed in a window it opened, which the owner never used. */
    mayDiscard({ agent, pid, behind }: Turn, button: string): boolean {
      if (typeof behind !== "object" || behind.pid !== pid || !DISCARD.includes(button)) return false;
      const e = opened.of(agent.id).find((o) => o.kind === "window" && o.windowId === behind.windowId && o.pid === pid);
      return !!e && whole(e).wrote && !whole(e).his;
    },
    /** After a Stop, or turned off: nothing more is done. */
    clear() {
      record.clear();
      timers.forEach((off) => off());
      timers.clear();
    },
  };
}
