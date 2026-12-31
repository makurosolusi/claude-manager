import { HelperError } from "../desktop/desktop.client.ts";
import { protectedApp } from "../desktop/desktop.gate.ts";
import { mayDrop, type Opened, plan } from "../desktop/desktop.opened.ts";
import type { Agent, Snap } from "../desktop/desktop.types.ts";
import { errorText } from "./desktop.deps.ts";
import { CLOSE_TOO, createRecord, FORGOT_MS, quoted, type RecordHost } from "./desktop.record.ts";
import { createReuse } from "./desktop.reuse.ts";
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
  /** The window that is being closed now, when its text may go with it. */
  let dropping: Opened | null = null;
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
    opened.sample(top(), !check() || handNow());
    if (stopped()) return;
    const front = await look(bare);
    if (!front) return;
    const todo = opened.of(agent.id).filter((e) => close || !e.told).sort((a, b) => Number(a.kind === "tab") - Number(b.kind === "tab"));
    for (const e of todo) {
      if (stopped()) break;
      const pin: Turn = { ...bare, pid: e.pid, app: e.app, behind: { pid: e.pid, windowId: e.windowId } };
      const end = await closeOne(e, pin, front.windowId, close);
      if (end === "gone" || end === "closed") {
        opened.drop(e);
        if (end === "closed") report.closed[e.kind]++;
      } else if (!stopped()) {
        e.told = true;
        report.left.push(left(whole(e), end === "front", close));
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
    const what = plan({ ...whole(e), made: e.made && counted(e) }, { frontId: inFront ? frontId : null, titles: [{ id: e.windowId, title: e.title }], protectedApp: protectedApp(now.bundleId, now.app) }, close);
    if (what === "keep") return inFront ? "front" : "kept";
    if (tab) return typeof tab === "object" ? closeTab(e, pin, tab, active ? null : now.title) : "kept";
    dropping = what === "discard" ? e : null;
    const r = await host.act(pin, { verb: "window", snap: "", op: "close" }, { relook: true, tidy: true });
    if (!r.ok) return "kept";
    if (r.asks && !(what === "discard" && (await discard(pin, r.asks)))) {
      await press(pin, "esc");
      return "kept";
    }
    return (await closed(pin)) ? "closed" : "kept";
  }

  /** Only in the question about saving. A look does not say what belongs to it, so the whole window must hold exactly one button of each kind. */
  async function discard(pin: Turn, asks: string): Promise<boolean> {
    const got = await host.request<{ snap: Snap; partly?: boolean }>("see", { image: false, ...pinned(pin) }).catch(() => null); // not seen is not proven
    if (!got || got.partly) return false;
    const { id, nodes } = got.snap;
    const only = (names: readonly string[]) => {
      const all = nodes.filter((n) => n.role === "AXButton" && names.includes(n.name.trim()));
      return all.length === 1 ? all[0]! : null;
    };
    const button = only(DISCARD);
    if (!button || !only(SAVE) || !only(CANCEL) || !asks.includes(JSON.stringify(button.name.trim()))) return false;
    host.found(pin, id);
    return (await click(pin, { ref: button.ref, snap: id }, "discard")).ok;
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
      if (r.ok && r.asks) await press(pin, "esc");
      else if (r.ok && ((await closed(pin)) || (await find(pin, { name: e.title, kind: "tab" })) === "none")) end = "closed";
    }
    const back = former ? await find(pin, { name: former, kind: "tab" }) : "none";
    if (typeof back === "object") await click(pin, back);
    return end;
  }

  function left({ kind, title, app, his, wrote }: Opened, inFront: boolean, close: boolean): string {
    const more = his ? ", the owner or another agent may have used it." : close ? "." : wrote ? `, with text you typed. If it was only a test: ${CLOSE_TOO}` : inFront ? `, in front. If the owner did not ask for it: ${CLOSE_TOO}` : ".";
    return `Left open: ${title ? quoted(title) : `a ${kind}`} in ${app}${more}`;
  }
  /** What the agent reads after its release, also of what there was no time for. */
  function words(agent: string, report: Report): string[] {
    const { window, tab } = report.closed;
    const counts = ([["window", window], ["tab", tab]] as const).filter(([, n]) => n > 0).map(([what, n]) => `${n} ${what}${n > 1 ? "s" : ""}`);
    return [...(counts.length ? [`Closed ${counts.join(" and ")} you had opened.`] : []), ...report.left, ...open(agent).map((e) => left(whole(e), false, true))];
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

  const { begin, before, after, ran, came, hand, loosen, acted, keeps } = record;
  return {
    begin, before, after, ran, came, reuse: createReuse(host, record), hand, loosen, acted, keeps, run, words, renew,
    /** The list of this job is over. */
    end: async (job: Parameters<typeof record.end>[0]) => (await record.end(job), renew(job.turn.agent)),
    has: (agent: string, close: boolean) => opened.of(agent).some((e) => close || !e.told),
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
