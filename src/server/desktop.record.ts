import { HelperError } from "../desktop/desktop.client.ts";
import { BROWSER_IDS } from "../desktop/desktop.gate.ts";
import { cut } from "../desktop/desktop.look.ts";
import { createOpened, isBlank, type Opened, opener, siteAhead, staysInTab, unedited, writes } from "../desktop/desktop.opened.ts";
import { type Named, QUIET_MS, type Snap, type Step } from "../desktop/desktop.types.ts";
import { type BrokerDeps, errorText } from "./desktop.deps.ts";
import { refusal } from "./desktop.say.ts";
import { type Front, type Job, type Mark, pinned, type StepHost, type Stepped, type Turn } from "./desktop.step.ts";

// Records what the lists of an agent open, and uses what is open instead of opening another (docs/plans/desktop-reuse-tidy-2026-12.md,
// brief 2). A missing fact records nothing, and the step works as it would without this. Titles are never logged.

const SAMPLE_MS = 2_000;
/** Windows with its own text an agent may leave in one program. */
const TYPED_MAX = 3;
const TITLE_MAX = 80;
/** What the owner says by voice is his own order: nothing of it is recorded. The id of AGENT in quick.steps.ts, which imports the broker. */
const VOICE = "quick-voice";
export const CLOSE_TOO = "claude-manager desktop release --close";

export interface RecordHost extends Pick<StepHost, "recheck" | "request" | "act" | "found"> {
  deps: Pick<BrokerDeps, "now" | "after" | "windows" | "isRunning" | "endApp">;
  mark(): Mark;
  /** Something works on the Mac right now, so what comes to the front may be its doing. */
  busy(): boolean;
  /** The helper is there to tell of the owner's hand. */
  live(): boolean;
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
  reused: boolean;
}

export const quoted = (title: string) => `"${cut(unedited(title), TITLE_MAX)}"`;
const isBrowser = (bundleId: string) => BROWSER_IDS.has(bundleId.toLowerCase());

export function createRecord(host: RecordHost) {
  const { deps } = host;
  const opened = createOpened();
  /** Tabs that need not be the one in front any more: their title is not read from the window again. In a browser's window it no longer tells of its text. */
  const loose = new WeakSet<Opened>();
  let unsample: (() => void) | null = null;
  let handAt = -Infinity;

  const top = (): number | null => deps.windows(true)?.[0]?.id ?? null;
  const handNow = () => deps.now() - handAt < QUIET_MS;
  /** His hand was still before this list began, and since then. */
  const quiet = (book: Book) => handAt + QUIET_MS <= book.began;
  const open = (agent: string) => opened.of(agent).filter((e) => !e.told);
  /** With what is known of the tabs in the same window. */
  const whole = (e: Opened): Opened => {
    const all = e.kind === "window" ? opened.inWindow(e.windowId) : [e];
    return { ...e, wrote: all.some((x) => x.wrote), his: all.some((x) => x.his) };
  };
  const entry = (turn: Turn, kind: Opened["kind"], { pid, bundleId, app }: Front, windowId: number, start = false): Opened =>
    ({ agent: turn.agent.id, kind, pid, bundleId, app, windowId, title: "", wrote: false, his: false, start, told: false });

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

  // ---- record ----

  /** Others may have changed tabs by now. */
  function loosen(except?: string) {
    for (const e of opened.all()) if (e.agent !== except) loose.add(e);
  }

  function begin({ agent }: Turn): Book | undefined {
    loosen(agent.id);
    const now = agent.id === VOICE ? null : deps.windows(false);
    return now ? { known: new Set(now.map((w) => w.id)), began: deps.now(), started: new Set(), unsure: new Set(), tab: null, reused: false } : undefined;
  }

  /** Records what is new on the screen; true: a window. What came while the owner's hand was active is his. */
  function note({ book, turn, bound }: Job): boolean {
    if (!book) return false;
    const now = deps.windows(true), { tab } = book;
    book.tab = null;
    if (!now) return false;
    const mine = quiet(book) && host.mark().epoch === turn.was.epoch;
    let made = false;
    for (const { id, pid } of now.filter((w) => !book.known.has(w.id))) {
      book.known.add(id);
      if (!mine || !bound || pid !== bound.pid || pid !== turn.pid || book.unsure.has(pid)) continue;
      opened.add(entry(turn, "window", bound, id, book.started.has(pid)));
      made = true;
    }
    if (tab && mine && !made) opened.add(entry(turn, "tab", tab, tab.windowId));
    if (opened.size()) unsample ??= deps.after(SAMPLE_MS, sample);
    return made;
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
    if (!open(agent.id).some((e) => first || (e.kind !== "app" && !e.title))) return;
    const now = await look(job.turn);
    if (now) saw(agent.id, now);
  }

  async function after(job: Job, step: Step, r: Stepped): Promise<void> {
    const { book, turn, bound } = job;
    if (!book) return;
    const sent = !("why" in r) || ("began" in r.why && r.why.began === true);
    const makes = sent && !book.reused && step.do === "act" ? opener(step.act) : null;
    book.reused = false;
    if (makes && bound) book.started.delete(bound.pid);
    const made = note(job);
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
    const { book, turn } = job;
    if (!book) return {};
    if (was === null) book.unsure.add(to.pid);
    if (was === false) {
      book.started.add(to.pid);
      if (quiet(book)) opened.add(entry(turn, "app", to, 0));
    }
    note(job);
    return was ? { note: to.title ? `it was already running; ${quoted(to.title)} is in front: work there instead of opening another` : "it was already running" } : {};
  }

  /** Between lists: whatever comes to the front now is the owner's doing. */
  function sample() {
    unsample = null;
    const all = deps.windows(false);
    if (all) for (const e of opened.all()) if (e.kind === "app" ? e.told && !all.some((w) => w.pid === e.pid) : !all.some((w) => w.id === e.windowId)) opened.drop(e);
    if (!opened.size()) return;
    if (!host.busy()) opened.sample(top(), handNow() || !host.live()); // without the helper nobody tells of his hand
    unsample = deps.after(SAMPLE_MS, sample);
  }
  function hand() {
    handAt = deps.now();
    if (opened.size()) opened.sample(top(), true);
  }

  // ---- reuse ----

  /** Before a step that opens a tab or window. done: it is not needed; send: this instead; null: as written. */
  async function reuse(job: Job, step: Step, ahead: Step[]): Promise<{ done: Stepped } | { send: Extract<Step, { do: "act" }>; note: string } | null> {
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
    if (isBlank(now.title) && mine.some((e) => e.windowId === now.windowId && !e.wrote)) return instead({ done: { note: "the window you opened is still empty and is used; no new window" } });
    const all = deps.windows(false);
    const typed = mine.filter((e) => e.wrote && all?.some((w) => w.id === e.windowId)).length;
    if (typed < TYPED_MAX) return null;
    return instead({ done: { why: { ...refusal("bad-input"), message: `You left ${typed} windows with your text open in ${now.app}. Work in one of them, or close them with "${CLOSE_TOO}". Nothing was sent.` } } });
  }

  function clear() {
    opened.all().forEach((e) => opened.drop(e));
    unsample?.();
    unsample = null;
  }

  return { opened, open, whole, look, find, top, handNow, loosen, begin, before, after, end, ran, came, hand, reuse, clear };
}
