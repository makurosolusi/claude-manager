import { HelperError } from "../desktop/desktop.client.ts";
import { BROWSER_IDS } from "../desktop/desktop.gate.ts";
import { cut } from "../desktop/desktop.look.ts";
import { createOpened, isBlank, isEdited, type Opened, opener, readsTrue, staysInTab, unedited, writes } from "../desktop/desktop.opened.ts";
import { type Act, type Named, QUIET_MS, type ReadAnswer, type Snap, type Step } from "../desktop/desktop.types.ts";
import { createCount } from "./desktop.count.ts";
import { type BrokerDeps, errorText } from "./desktop.deps.ts";
import { type Front, type Job, type Mark, pinned, type StepHost, type Stepped, type Turn } from "./desktop.step.ts";

// Records what the lists of an agent open (docs/plans/desktop-reuse-tidy-2026-12.md, brief 2). A missing fact records nothing, and the step works as it would without this. Titles are never logged.

const SAMPLE_MS = 2_000;
/** So long after an agent's last list what it left is closed for it; until then the watch on the owner's hand is kept on, by a request every KEEP_MS. */
export const FORGOT_MS = 600_000;
const KEEP_MS = 60_000;
const TITLE_MAX = 80;
/** What the owner says by voice is his own order: nothing of it is recorded. The id of AGENT in quick.steps.ts, which imports the broker. */
export const VOICE = "quick-voice";
export { CLOSE_TOO, KEEP_IT } from "./desktop.say.ts";

export interface RecordHost extends Pick<StepHost, "recheck" | "request" | "act" | "found"> {
  deps: Pick<BrokerDeps, "now" | "after" | "windows" | "isRunning">;
  mark(): Mark;
  /** Something works on the Mac right now, so what comes to the front may be its doing. */
  busy(): boolean;
  /** Since when the helper watches the owner's hand without a gap; null: it does not. */
  watched(): number | null;
}
/** What one list knows of the windows. */
export interface Book {
  /** Windows that were there before, or are recorded. */
  known: Set<number>;
  began: number;
  /** Programs this list started; and those of which nobody could say whether they ran. */
  started: Set<number>;
  unsure: Set<number>;
  /** The window a tab was opened in, until it is sure that it did not become a window. */
  tab: Front | null;
  /** The last step opens a window, which has not shown yet. */
  due: boolean;
  reused: boolean;
}

export const quoted = (title: string) => `"${cut(unedited(title), TITLE_MAX)}"`;
export const isBrowser = (bundleId: string) => BROWSER_IDS.has(bundleId.toLowerCase());

export function createRecord(host: RecordHost) {
  const { deps } = host;
  const opened = createOpened();
  /** Tabs that need not be the one in front any more: their title is not read from the window again. In a browser's window it no longer tells of its text. */
  const loose = new WeakSet<Opened>();
  const { young, seen, own, count, counted } = createCount(deps, opened);
  /** Windows that a step went to, or that were looked at before it: what is in them now does not tell what was. */
  const touched = new Set<number>();
  let unsample: (() => void) | null = null, handAt = -Infinity;
  /** The last look whether he is watched, the last request that kept that on, and the last list. */
  let checkedAt = -Infinity, keptAt = -Infinity, workedAt = -Infinity, dueAt = -Infinity;

  const top = (): number | null => deps.windows(true)?.[0]?.id ?? null;
  const handNow = () => deps.now() - handAt < QUIET_MS;
  /** His hand was still before this list began, and since then. */
  const quiet = (book: Book) => handAt + QUIET_MS <= book.began;
  const open = (agent: string) => opened.of(agent).filter((e) => !e.told);
  /** With what is known of the tabs in the same window. */
  const whole = (e: Opened): Opened => {
    const all = e.kind === "window" ? opened.inWindow(e.windowId) : [e];
    return { ...e, wrote: all.some((x) => x.wrote), his: all.some((x) => x.his), sure: all.every((x) => x.sure) };
  };
  const entry = (turn: Turn, kind: Opened["kind"], { pid, bundleId, app }: Front, windowId: number, start = false, made = false): Opened =>
    ({ agent: turn.agent.id, kind, pid, bundleId, app, windowId, title: "", wrote: false, his: false, start, told: false, made, sure: host.watched() !== null, young: young.has(pid), empty: false });

  /** The window at work as it is now. Null: it cannot be told; the step itself finds out what is wrong. */
  const look = (turn: Turn): Promise<Front | null> => host.request<{ front: Front }>("front", pinned(turn)).then((r) => r.front, () => null);
  async function find(turn: Turn, named: Named): Promise<{ ref: number; name: string; snap: string } | "none" | "unsure"> {
    try {
      const { snap } = await host.request<{ snap: Snap }>("find", { named, wait: 0, scroll: false, pid: turn.pid, ...pinned(turn) });
      const [node] = snap.nodes;
      if (!node) return "unsure";
      host.found(turn, snap.id);
      return { ref: node.ref, name: node.name, snap: snap.id };
    } catch (err) {
      return err instanceof HelperError && err.code === "not-found" ? "none" : "unsure";
    }
  }

  // ---- the owner's hand ----

  /** False: since the last look here he was not watched all the time, so nobody can say what he did. */
  function check(): boolean {
    const since = host.watched(), all = since !== null && since <= checkedAt;
    checkedAt = deps.now();
    if (!all) opened.unwatched();
    return all;
  }
  /** Keeps the watch on with the helper's cheapest request: with no form filled it reads no window and touches no program. */
  function keep() {
    const now = deps.now();
    if (now - Math.max(workedAt, keptAt) < KEEP_MS || !keeps()) return;
    keptAt = now;
    host.request("settle", { fills: true }).catch(() => {}); // he is not watched then, which `check` finds
  }
  const keeps = () => opened.size() > 0 && deps.now() - Math.max(workedAt, dueAt) < FORGOT_MS;
  /** An agent still has to decide about its text. Unwatched, a window in front would count as the owner's before the agent is asked. */
  const undecided = () => void (dueAt = deps.now());
  function hand() {
    handAt = deps.now();
    if (opened.size()) opened.sample(top(), true);
  }
  /** Between lists: whatever comes to the front now is the owner's doing. */
  function sample() {
    unsample = null;
    const all = deps.windows(false);
    if (all) for (const e of opened.all()) if (!all.some((w) => w.id === e.windowId)) opened.drop(e);
    if (!opened.size()) return;
    if (!host.busy()) {
      if (all) count(all);
      opened.sample(top(), !check() || handNow());
      keep();
    }
    unsample = deps.after(SAMPLE_MS, sample);
  }

  // ---- record ----

  /** The window this turn works in; null: it cannot be told. */
  const windowOf = ({ behind }: Turn): number | null => (typeof behind === "object" ? behind.windowId : behind === undefined ? top() : null);
  /** Before an act of any agent is sent. A window that another agent opened counts as used from then on. */
  function acted(turn: Turn, act: Act) {
    const makes = opener(act);
    for (const e of opened.of(turn.agent.id)) if (e.past === "named") e.past = "before";
    if ((!opened.size() && !young.size) || makes === "window") return; // a young program's window may be there and not be listed yet
    const { agent, behind, pid } = turn, at = windowOf(turn);
    if (at !== null) touched.add(at);
    // Behind, keys and menus go to the program's own main window, whichever is meant.
    const main = behind !== undefined && (makes === "tab" || act.verb === "key" || act.verb === "type");
    for (const e of opened.all()) {
      if (e.windowId !== at && !((main || at === null) && (pid === undefined || e.pid === pid))) continue;
      touched.add(e.windowId);
      if (makes === "tab") e.empty = false; // a look shows only the tab in front, and another may hold text of the owner
    }
    if (makes) return;
    opened.others(agent.id, at, pid ?? null);
    if (main) opened.others(agent.id, null, pid ?? null);
  }

  /**
   * Directly before a step that may change the window at work: is one that no step of the agent made still empty? Looked at once, and what is
   * not seen is not proven. A look does not tell the text of a field, so that is read. A list with numbers of an older look gets none: the
   * helper would forget that one.
   */
  async function blank({ book, turn, snap: older }: Job, step: Step): Promise<void> {
    if (!book || older !== undefined || !(step.do === "draw" || (step.do === "act" && !opener(step.act)))) return;
    const mine = opened.of(turn.agent.id).filter((o) => !o.made && o.kind === "window" && readsTrue(o.bundleId) && !touched.has(o.windowId));
    const at = mine.length ? windowOf(turn) : null, e = mine.find((o) => o.windowId === at);
    if (!e) return;
    touched.add(e.windowId);
    const got = await host.request<{ snap: Snap; partly?: boolean }>("see", { image: false, ...pinned(turn) }).catch(() => null); // not seen is not proven
    if (!got || got.partly || got.snap.windowId !== e.windowId) return;
    const { id: snap, title, nodes } = got.snap, [area, more] = nodes.filter((n) => n.role === "AXTextArea");
    if (!area || more || !isBlank(title) || isEdited(title)) return;
    const held = await host.request<ReadAnswer>("read", { at: { ref: area.ref }, snap, ...pinned(turn) }).catch(() => null); // the same
    e.empty = held?.text === "" && !held.more;
  }

  /** Others may have changed tabs by now. */
  function loosen(except?: string) {
    for (const e of opened.all()) if (e.agent !== except) loose.add(e);
  }

  function begin({ agent }: Turn): Book | undefined {
    loosen(agent.id);
    workedAt = deps.now();
    const now = agent.id === VOICE ? null : deps.windows(false);
    if (now) count(now);
    return now ? { known: new Set(now.map((w) => w.id)), began: deps.now(), started: new Set(), unsure: new Set(), tab: null, due: false, reused: false } : undefined;
  }

  /** Records what is new on the screen; true: a window. What came while the owner's hand was active is his. `due`: the step before opens one. */
  function note({ book, turn, bound }: Job, due = book?.due ?? false): boolean {
    if (!book) return false;
    const now = seen(), { tab } = book;
    book.tab = null;
    book.due = false;
    if (!now) return false;
    const mine = quiet(book) && host.mark().epoch === turn.was.epoch;
    const fresh = now.filter((w) => !book.known.has(w.id));
    fresh.forEach((w) => book.known.add(w.id));
    check(); // before anything new is listed: what was before says nothing of it
    const came = bound && mine ? fresh.filter(({ pid }) => pid === bound.pid && pid === turn.pid && !book.unsure.has(pid)) : [];
    for (const { id, pid } of came) {
      const start = book.started.has(pid);
      // One step makes one window. What its program brings back at the start may come late, so that has to be there already.
      const made = due && came.length === 1 && (!start || opened.of(turn.agent.id).some((e) => e.start && e.pid === pid));
      opened.add(entry(turn, "window", bound!, id, start && !made, made));
      own(turn.agent.id, id);
    }
    for (const w of fresh) if (!due || came.length !== 1 || w !== came[0]) opened.extra(w.pid);
    if (tab && mine && !came.length) opened.add(entry(turn, "tab", tab, tab.windowId));
    if (opened.size()) unsample ??= deps.after(SAMPLE_MS, sample);
    book.due = due && !fresh.length;
    return came.length > 0;
  }

  /** What a step saw in the window at work. */
  function saw(agent: string, { windowId, title }: Front) {
    const e = opened.inWindow(windowId).at(-1);
    if (e?.agent !== agent || (e.kind === "tab" && loose.has(e))) return opened.titled(windowId, "");
    const { wrote } = e;
    opened.titled(windowId, title);
    if (wrote && loose.has(e) && isBrowser(e.bundleId)) e.wrote = true;
  }

  async function before(job: Job, first: boolean): Promise<void> {
    if (!job.book) return;
    note(job);
    const { agent } = job.turn;
    if (!open(agent.id).some((e) => first || !e.title)) return;
    const now = await look(job.turn);
    if (now) saw(agent.id, now);
  }

  async function after(job: Job, step: Step, r: Stepped): Promise<void> {
    const { book, turn } = job;
    if (!book) return;
    const sent = !("why" in r) || ("began" in r.why && r.why.began === true);
    const makes = sent && !book.reused && step.do === "act" ? opener(step.act) : null;
    book.reused = false;
    const made = note(job, makes === "window");
    const mine = opened.of(turn.agent.id);
    if (sent && !staysInTab(step)) mine.forEach((e) => loose.add(e));
    if (!mine.length && makes !== "tab") return;
    const now = await look(turn);
    if (sent && writes(step)) {
      const at = now && opened.inWindow(now.windowId).at(-1);
      if (!now) mine.forEach((e) => (e.wrote = true)); // in one of them, and nobody can say which
      else if (at?.kind === "tab" && at.agent === turn.agent.id && !loose.has(at)) at.wrote = true;
      else opened.wrote(now.windowId);
    }
    if (!now) return;
    saw(turn.agent.id, now);
    if (makes === "tab" && !made && now.pid === turn.pid) book.tab = now;
  }

  /** The list is over. Nothing is closed: the agent may go on. */
  async function end(job: Job): Promise<void> {
    await before(job, true);
    workedAt = deps.now();
    if (!opened.size()) return;
    const front = top();
    if (handAt >= (job.book?.began ?? deps.now() - SAMPLE_MS)) opened.sample(front, true);
    else if (front !== null) opened.titled(front, "");
  }

  /** Whether this program runs, asked before it is opened; null: not known, or not asked. */
  async function ran({ book }: Job, bundleId: string): Promise<boolean | null> {
    if (!book) return null;
    return deps.isRunning(bundleId).catch((err) => {
      console.error(`desktop: ${errorText(err)}`);
      return null;
    });
  }
  /** It came to the front. The note for its step. */
  function came(job: Job, to: Front, was: boolean | null): { note?: string } {
    const { book } = job;
    if (!book) return {};
    if (was === null) book.unsure.add(to.pid);
    if (was === false) book.started.add(to.pid);
    if (!was) young.add(to.pid);
    note(job);
    return was ? { note: to.title ? `it was already running; ${quoted(to.title)} is in front: work there instead of opening another` : "it was already running" } : {};
  }

  function clear() {
    opened.all().forEach((e) => opened.drop(e));
    touched.clear();
    unsample?.();
    unsample = null;
  }

  return { opened, open, whole, counted, look, find, top, handNow, check, keeps, undecided, acted, blank, loosen, begin, note, before, after, end, ran, came, hand, clear };
}
