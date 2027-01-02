import { HelperError, type HelperMethod } from "../desktop/desktop.client.ts";
import { isZone, judge, neverApp, NEWLINE_RE, parseKeys } from "../desktop/desktop.gate.ts";
import { cut, kindOf } from "../desktop/desktop.look.ts";
import { orderStrokes } from "../desktop/desktop.order.ts";
import { pathToStrokes } from "../desktop/desktop.path.ts";
import { writeRead } from "../desktop/desktop.steps.ts";
import { type Act, type ActResult, type Agent, type Claim, type Count, type DesktopStatus, type DoneStep, type For, type Front, type Kind, type Middle, type Named, type NearBy, type Node, type On, type Opens, type Place, type Point, type Probe, type ReadAnswer, type Reason, type Rect, type Shown, type Snap, type Spot, type Step, UNSEEN, type Zone } from "../desktop/desktop.types.ts";
import { plainText, STAYED_TEXT, tidy, unsureText } from "../desktop/desktop.words.ts";
import { FINDER_ID, SPOTLIGHT_ID } from "../desktop/desktop.zones.ts";
import { type FoundApp, plainName } from "./desktop.apps.ts";
import { type BrokerDeps, errorText } from "./desktop.deps.ts";
import { askPlace, type Comes, type Found, isIt, isNeverWindow, missingIn, ZONE_NAME, zoneOf } from "./desktop.place.ts";
import type { Book } from "./desktop.record.ts";
import { refusal, type Refusal } from "./desktop.say.ts";
import type { Tidy } from "./desktop.tidy.ts";

// Does one step of a list (docs/plans/desktop-fast-t2140.md, sections 3, 5 and 6). What touches the Mac's mouse goes through
// `act` of the broker, as a single command does; here a name becomes a place, and an app comes to the front.

/** The moment work began: how many Stops, other breaks and moves of the owner's hand there had been. The hand ends a turn in front only. */
export interface Mark { epoch: number; breaks: number; hands: number }
/** One agent's work on the Mac: a single command or a step of a list. */
export interface Turn {
  agent: Agent;
  was: Mark;
  /** Nobody waits for the answer any more. */
  gone(): boolean;
  step?: { n: number; of: number };
  /** The program it may act in; any when it is not set. */
  pid?: number;
  /** A window that need not be in front: its program's name until it is found, then the window itself. */
  behind?: string | { pid: number; windowId: number };
  /** The place of macOS itself that this step or look is about; never with `behind`. */
  on?: On;
  /** Where the drag of this step ends, when that is not where it begins. */
  end?: On;
  /** The name of the program it works in; of one behind from the start, as the agent wrote it until it is found. */
  app?: string;
}
/** What every request says besides about the window or place; nothing for the window in front. */
export const pinned = ({ behind, on }: Turn): { behind?: Turn["behind"]; on?: On } => ({ ...(behind === undefined ? {} : { behind }), ...(on ? { on } : {}) });
export interface ActOptions {
  /** The agent's own word on what it leads to. */
  claim?: Claim;
  /** Press only when the checkbox is not already so. */
  set?: boolean;
  /** For keys: when the window is another one by now, look once more by itself. */
  relook?: boolean;
  /** Found by names that only one thing has: it is still the same one when its row says something else. */
  unique?: boolean;
  /** What the first look of a step found, kept by the broker for when the step is done a second time. */
  first?: { meant?: string };
  /** A drawing goes out in these parts; it is judged once, as a whole. */
  send?: { gapMs: number; parts: { strokes: Strokes; timeoutMs: number }[] };
  /** Closing what an agent opened: the owner is never asked, and his hand ends it. "discard": it may drop the text the agent typed there. Set by desktop.tidy.ts only, never from a call. */
  tidy?: true | "discard";
  /** What the search itself saw at the step's places, as the helper sent it: the first look, checked like any other. */
  probe?: Probe;
}
export type NotDone = Exclude<ActResult, { ok: true }>;
/**
 * note: it was not needed. unconfirmed: it went out, and nothing confirms it: a value or a window could not be read back.
 * comes: it may bring another program to the front. from: with `comes`, in a place of macOS only, as `Stepped` has it. wrote: the keyboard is still where it went. asks: the question a closing window asks, for the agent only.
 */
export type Acted = ({ ok: true; note?: string; unconfirmed?: true; proof?: string; comes?: Comes; from?: Front | null; wrote?: Field; asks?: string } & Count) | NotDone;
/** Where a step wrote: a text area, or any other field, where Enter and the arrows act on what the program shows for the text, which may come late. */
type Field = "area" | "line";
type Strokes = [number, number][][];
export type Near = NearBy[];
export type { Front };

/** What a step needs of the broker. */
export interface StepHost {
  deps: Pick<BrokerDeps, "now" | "after" | "audit" | "findApp" | "openApp">;
  recheck(turn: Turn): Refusal | null;
  request<T>(m: HelperMethod, fields: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  /** A wait that Stop ends at once. */
  cuttable<T>(work: Promise<T>): Promise<T>;
  /** What the live helper understands. */
  speaks(): number;
  failed(m: HelperMethod, err: unknown, turn: Turn): Refusal;
  act(turn: Turn, act: Act, options?: ActOptions): Promise<Acted>;
  /** What the agent opened, and what is open already. */
  tidy: Pick<Tidy, "ran" | "came" | "reuse">;
  /** The agent's own look with this id, while it is the last one and good for this turn. */
  lookOf(turn: Turn, id: string | undefined): Snap | null;
  /** The place of macOS itself that look was made of. */
  lookedOn(turn: Turn, id: string | undefined): On | undefined;
  /** The id of the newest look an action of this turn may be based on. */
  newest(turn: Turn): string | null;
  found(turn: Turn, id: string): void;
  touch(agent: Agent): void;
  show(turn: Turn, verb: NonNullable<DesktopStatus["action"]>["verb"], name: string, app: string): void;
}

/** A list at work. */
export interface Job {
  turn: Turn;
  /** The look its element numbers and pixels belong to. */
  snap?: string;
  /** The window it works in, from its first step in one on. */
  bound: Front | null;
  /** While it is bound to none: the window its agent was shown, the only one it may begin in unasked; null when it was never shown one. */
  shown: Shown | null;
  /** Behind: the windows it worked in before a step named another one, the last at the end. */
  back?: Front[];
  /** Where the drag of this step ends, as the helper found it. */
  end?: On;
  /** The window at work, which the window a drag began in still covers: the next step there brings it to the front. */
  due?: Place;
  /** Characters this list has read so far. */
  read?: number;
  /** Something was sent that may still move the screen. */
  stirred: boolean;
  /** The step before only wrote, and the keyboard is still there: the next one may write on without a wait, with a key only in a text area. */
  wrote?: Field;
  /** When its time is over. */
  until: number;
  /** What it knows of the windows; none when nothing is recorded. */
  book?: Book;
  /** So many steps after this one are not needed any more. */
  skip?: number;
}
export type Stopped = { why: NotDone; near?: Near };
/** from: with `comes`, the window in front right before it; null: surely none; absent: it could not be told. */
export type Stepped = ({ note?: string; proof?: string; comes?: Comes; from?: Front | null } & Pick<DoneStep, "text" | "more" | "again">) | Stopped;
/** What the second look at a filled field shows: its text, another one, or nothing that tells. */
export type Filled = "done" | "other" | "sent";
/** The helper's proof for a field that showed its text once and waits for that look. */
export const TEXT_ONCE = "text-once";

export const RUN_MAX_MS = 120_000;
/** Characters of one `read`, and of all reads of one list (UTF-16 units). */
const READ_MAX = 20_000, READ_LIST_MAX = 60_000;
const READ_FULL = `A list reads at most ${READ_LIST_MAX.toLocaleString("en-US")} characters. Start another list.`;
/** At most so many units, without half of a character at the end. */
const cutUnits = (s: string, max: number) => s.slice(0, s.length > max && /[\ud800-\udbff]/.test(s[max - 1]!) ? max - 1 : max);
const FIND_MS = 2_500, SETTLE_MS = 1_000;
/** Characters of a found name in a step's note. */
const FOUND_CUT = 120;
const APP_WAIT_MS = 5_000, APP_POLL_MS = 100;
/** How long the Open or Save window that a click opens may take to come, and the time between two looks at it. */
const PANEL_WAIT_MS = 3_000, PANEL_POLL_MS = 100;
/** A window that comes back to the screen may look closed for a moment. */
const CLOSED_AGAIN_MS = 200;
/** Points of a drawing: furthest off the curve, longest step, and the part of the place left free on each side. */
const DRAW_FLAT = 0.1, DRAW_GAP = 4, DRAW_MARGIN = 0.04;
const DRAW_GAP_MS = 6;
/** Points of the screen: a drag beginning this close to a line may take hold of it, and move it. */
const DRAW_NEAR = 16;
/** What a point and a line take as measured, with the helper's looks in between. */
const POINT_MS = 10, STROKE_MS = 200;
const PART_MS = 5_000, DRAW_MAX_MS = 60_000;
/** A line is never cut in two, so it has to fit in one part. */
const LINE_MAX_MS = 57_000;
/** An action's own limit in the client, and how much longer than the helper itself we wait for a part. */
const ACT_MS = 9_000, HELPER_EXTRA_MS = 1_000;
/** What one more press of a repeated key may take. */
const KEY_AGAIN_MS = 80;
/** The time the helper takes for `clear` on top (native/desktop/Clear.swift): it closes them stack by stack. */
export const CLEAR_MS = 10_000;
/** The limit of an action: a step that is meant to last gets that time on top. A drawing has its own (`ActOptions.send`). */
export function actLimitMs(act: Act): number {
  if (act.verb === "click") return ACT_MS + (act.ms ?? 0) * (act.count ?? 1);
  if (act.verb === "drag") return ACT_MS + (act.pauseMs ?? 0);
  if (act.verb === "key") return ACT_MS + (act.ms ?? 0) + (act.times ?? 0) * KEY_AGAIN_MS;
  if (act.verb === "clear") return ACT_MS + CLEAR_MS;
  return ACT_MS;
}
const NO_END = "One of the two ends of the drag is not there. Look at both places with `desktop see --in`.";
const MIXED_DRAG = "Give both ends of a drag by name, or both by number or pixel.";
/** What the thing a step names has to take; a drag goes anywhere. */
const FOR: Partial<Record<Act["verb"], For>> = { click: "press", hover: "press", fill: "fill", set: "set", pick: "pick", select: "text", scroll: "scroll" };
const DRAW_IN_PIXEL = "Draw in a name or an element number, or use at x,y,w,h.";
const TOO_LONG = `The list took more than ${RUN_MAX_MS / 1000} s.`;

/** A later look may still find it. */
const MAY_COME: ReadonlySet<Reason> = new Set<Reason>(["not-found", "ambiguous", "covered", "disabled"]);
/** What the helper says when a wait for something to go is not over (`search` in native/desktop/Sight.swift). Its other `changed`, such as a closed window, end a step. */
export const STILL_THERE = "It is still there.";
/** What it says instead of scrolling in another window than that of `scrollIn`, or one with another title (`Refused.scrollsElsewhere` there). */
export const SCROLLS_ELSEWHERE = "This window was not judged for scrolling.";
/** From here on (`speaks`) a helper checks `scrollIn`, and looks at the `act` of a search. */
const ONE_MESSAGE = 3;
/** Opening another app does not help against these. */
const NO_APP_NOW: ReadonlySet<Reason> = new Set<Reason>(["off", "unsupported", "permission", "locked", "paused", "asking", "stopped", "helper"]);

const isNamed = (at: Spot | Middle | undefined): at is Named => at !== undefined && "name" in at;
const isMiddle = (to: Spot | Middle | undefined): to is Middle => to !== undefined && "middle" in to;
/** All of these are names that only one thing has; "Archive #2" is another one once the list has moved. */
const isUnique = (...places: (Spot | Middle | undefined)[]) => places.every((at) => isNamed(at) && at.nth === undefined);
/** The helper answers `{}` when what was to go is gone: there is nothing to act on. */
const GONE = { id: "", nodes: [] as Node[] } as Snap;
/** Names compared as the helper does: `plainName` in native/desktop/Find.swift. */
const bareName = (s: string) => tidy(s.replace(/[:*…\s]+$/u, "")).toLowerCase();
const foundText = (node: Node, kind?: Kind) => `found ${kind ?? kindOf(node)} ${JSON.stringify(cut(tidy(node.name), FOUND_CUT))}`;
const bad = (what: string): Stopped => ({ why: refusal("bad-input", { what }) });

/** Keys that leave the keyboard where it is in a text area; in any other field Enter may send it all off. */
const STAYS = new Set(["enter", "backspace", "delete", "up", "down", "left", "right", "home", "end"]);
/** The key, when neither Cmd nor Ctrl makes a command of it. */
function plainKey(keys: string): string | null {
  const got = parseKeys(keys);
  return got && !got.mods.includes("cmd") && !got.mods.includes("ctrl") ? got.key : null;
}
/** The field the keyboard is still in after it; undefined when it may be elsewhere. */
export function staysInField(act: Act, { target }: Probe): Field | undefined {
  const area = target.role === "AXTextArea";
  const stays = act.verb === "type" ? !act.text.includes("\t") && (area || !NEWLINE_RE.test(act.text)) : act.verb === "key" && area && STAYS.has(plainKey(act.keys) ?? "");
  return stays ? (area ? "area" : "line") : undefined;
}
const writesOn = (s: Step): boolean => s.do === "act" && !s.place && (s.act.verb === "type" || (s.act.verb === "key" && plainKey(s.act.keys) !== null));

const isSame = (a: On, b: On): boolean => a.at === b.at && a.pid === b.pid && a.windowId === b.windowId;

/** A search scrolls by itself only where the rules let a `scroll` go without a question. */
function mayScroll(agent: Agent, { pid, app, bundleId, title }: Front): boolean {
  const target = { role: "", subrole: "", name: "", help: "", context: [], secure: false, trash: false };
  return "go" in judge({ verb: "scroll", snap: "front", at: { ref: 0 }, dx: 0, dy: 1 }, { hash: "", spot: "", pid, app, bundleId, title, target }, new Set(), agent);
}

export type Stepper = ReturnType<typeof createStepper>;

/** `sleep` ends early when something happens that a list must look at. */
export function createStepper(host: StepHost, sleep: (ms: number) => Promise<void>) {
  const { deps } = host;

  /** Why the list may not go on now. */
  function ended({ turn, until }: Job): Refusal | null {
    const no = host.recheck(turn);
    if (no) return no;
    if (turn.gone()) return refusal("see-first");
    return deps.now() >= until ? { ...refusal("see-first"), message: TOO_LONG } : null;
  }

  async function front(turn: Turn): Promise<{ front: Front } | { no: Refusal }> {
    try {
      return { front: (await host.request<{ front: Front }>("front", pinned(turn))).front };
    } catch (err) {
      return { no: host.failed("front", err, turn) };
    }
  }

  function pin(turn: Turn, to: Front) {
    turn.pid = to.pid;
    turn.app = to.app;
    if (turn.behind !== undefined) turn.behind = { pid: to.pid, windowId: to.windowId };
  }

  function bindTo(job: Job, to: Front) {
    job.bound = to;
    job.shown = null;
    pin(job.turn, to);
  }

  /** Finds the window behind that a single look is about. */
  async function bind(turn: Turn): Promise<Refusal | null> {
    const got = await front(turn);
    if ("no" in got) return got.no;
    if (neverApp(got.front.bundleId, got.front.app)) return refusal("never");
    pin(turn, got.front);
    return host.recheck(turn);
  }

  /** Waits until the window is still, when something sent before may still move it. */
  async function settle(job: Job): Promise<Refusal | null> {
    if (!job.stirred) return null;
    try {
      await host.request("settle", { max: SETTLE_MS, ...pinned(job.turn) });
    } catch (err) {
      return host.failed("settle", err, job.turn);
    }
    job.stirred = false;
    return ended(job);
  }

  /** What the helper says of the `count` fields that waited for their second look. No answer about them, as after a Stop, is no proof. */
  async function filled({ turn }: Job, count: number): Promise<Filled[]> {
    try {
      const { fills } = await host.request<{ fills?: unknown }>("settle", { fills: true, ...pinned(turn) }, ACT_MS);
      if (Array.isArray(fills) && fills.length === count) return fills.map((f) => (f === "done" || f === "other" ? f : "sent"));
      console.error(`desktop: settle: the helper did not tell of all ${count} fields`);
    } catch (err) {
      host.failed("settle", err, turn);
    }
    return Array<Filled>(count).fill("sent");
  }

  /** Looks for it; `still`: without scrolling; `any`: for a wait only, its beginning or one of several will do; `act`: the step it is for, looked at in the same message. */
  async function find(job: Job, named: Named, { ms = FIND_MS, still = false, ...more }: { ms?: number; still?: boolean; to?: Named | Middle; toOn?: On; for?: For; gone?: true; any?: true; act?: Record<string, unknown> } = {}): Promise<{ snap: Snap; probe?: Probe } | Stopped> {
    // The names in such a window are not told either, whatever the helper says.
    if (job.bound && !(job.turn.on && isZone(job.turn.on.at)) && neverApp(job.bound.bundleId, job.bound.app)) return { why: refusal("never") };
    const { turn, bound } = job;
    let scroll = false, scrollIn: Pick<Front, "windowId" | "title"> | undefined;
    /** By the window in front now: a step before may have changed its page. */
    const judged = async (): Promise<Refusal | null> => {
      const got = await front(turn);
      if ("no" in got) return got.no;
      scroll = mayScroll(turn.agent, got.front);
      scrollIn = undefined;
      return ended(job);
    };
    // In the menu bar and the Dock a scroll is no way to find anything: it turns a volume or switches a window.
    if (!still && (!turn.on || turn.on.at === "notifications")) {
      // The window at work is judged as it was; the helper scrolls only while it is still that one.
      if (!turn.on && bound && !more.toOn && host.speaks() >= ONE_MESSAGE && mayScroll(turn.agent, bound)) {
        scroll = true;
        scrollIn = { windowId: bound.windowId, title: bound.title };
      } else {
        const no = await judged();
        if (no) return { why: no };
      }
    }
    for (let left = Math.min(ms, job.until - deps.now()); ; ) {
      const wait = Math.min(FIND_MS, left);
      left -= wait;
      let last: Stopped | null = null;
      try {
        const { snap, probe } = await host.request<{ snap: Snap; probe?: Probe }>("find", { named, ...more, wait, scroll, ...(scrollIn ? { scrollIn } : {}), pid: turn.pid, ...pinned(turn) });
        const no = ended(job);
        if (no) return { why: no };
        if (more.gone) return { snap: GONE };
        host.found(turn, snap.id);
        return { snap, ...(probe ? { probe } : {}) };
      } catch (err) {
        if (scrollIn && err instanceof HelperError && err.code === "changed" && err.message === SCROLLS_ELSEWHERE) {
          const no = ended(job) ?? (await judged());
          if (no) return { why: no };
          left = Math.min(ms, job.until - deps.now()); // searched as if that had been asked first
          continue;
        }
        const stays = more.gone && err instanceof HelperError && err.code === "changed" && err.message === STILL_THERE;
        if (!stays || left <= 0) { // `failed` would also forget the agent's look, and nothing has changed yet
          const failed = host.failed("find", err, job.turn);
          const why = stays && failed.refused === "changed" ? refusal("changed", { own: STAYED_TEXT }) : failed;
          last = { why, ...(err instanceof HelperError && err.near ? { near: err.near } : {}) };
          if (!MAY_COME.has(why.refused)) return last;
        }
      }
      const no = ended(job);
      if (no) return { why: no };
      if (last && left <= 0) return last;
      host.touch(job.turn.agent);
    }
  }

  async function act(job: Job, a: Act, options: ActOptions = {}): Promise<Stepped> {
    const { turn, bound } = job;
    const r = await host.act(turn, a, options);
    if (!r.ok) return { why: r };
    if (r.note) return { note: r.note };
    job.stirred = true;
    job.wrote = r.wrote;
    const more = r.asks ?? unsureText(r);
    const from = turn.on && isZone(turn.on.at) ? r.from : bound; // only an act in a window checks that it is the one in front
    return { ...(more ? { note: `sent; ${more}` } : {}), ...(r.proof === undefined ? {} : { proof: r.proof }), ...(r.comes ? { comes: r.comes, from } : {}) };
  }

  /** Until an Open or Save window is in front and stands still, or its time is over: what is there then, `act` finds out and judges. */
  async function panelComes(job: Job, a: Extract<Step, { do: "act" }>["act"]):Promise<Refusal | null> {
    const { turn } = job;
    for (const end = deps.now() + PANEL_WAIT_MS; ; ) {
      try {
        const { snap } = await host.request<{ snap: Snap }>("see", { image: false, ...pinned(turn) });
        const look = () => host.request<{ probe: Probe }>("probe", { act: { ...a, snap: snap.id }, ...pinned(turn) });
        const { probe } = await look();
        if (turn.pid !== undefined && probe.pid !== turn.pid) return ended(job); // another program came to the front
        if (probe.panel) {
          await sleep(PANEL_POLL_MS);
          await look(); // the helper answers `changed` when it is another window by now, or at another place
          const no = ended(job);
          if (!no) host.found(turn, snap.id);
          return no;
        }
      } catch (err) {
        if (!(err instanceof HelperError) || err.code !== "changed") return ended(job); // the step itself finds out what is wrong
      }
      const no = ended(job);
      if (no || deps.now() >= end) return no;
      await sleep(PANEL_POLL_MS);
    }
  }

  async function acting(job: Job, { act: a, set }: Extract<Step, { do: "act" }>, again: ActOptions): Promise<Stepped> {
    const at = "at" in a ? a.at : undefined, to = "to" in a ? a.to : undefined;
    if (a.verb === "file") {
      const no = await panelComes(job, a);
      return no ? { why: no } : act(job, { ...a, snap: host.newest(job.turn) ?? "" }, { relook: true, ...again });
    }
    if (at === undefined) { // it names nothing to wait for, so what the step before began has to be over; only what writes on comes in order anyway
      const no = job.wrote === "area" || (job.wrote && a.verb === "type") ? ended(job) : await settle(job);
      delete job.wrote;
      return no ? { why: no } : act(job, { ...a, snap: host.newest(job.turn) ?? "" } as Act, { relook: true, claim: again.claim });
    }
    if (to !== undefined && !isMiddle(to) && isNamed(at) !== isNamed(to)) return bad(MIXED_DRAG);
    if (!isNamed(at)) {
      const no = await settle(job);
      return no ? { why: no } : act(job, { ...a, snap: job.snap ?? "" } as Act, { set, claim: again.claim });
    }
    const { turn, end } = job;
    // Two places that turn out to be one window: a drag as any other.
    if (end && !isSame(end, turn.on ?? { at: "window", pid: job.bound!.pid, windowId: job.bound!.windowId })) turn.end = end;
    const use = FOR[a.verb];
    const both = isNamed(to) || isMiddle(to), elsewhere = both && (turn.end !== undefined || isMiddle(to));
    const got = await find(job, at, {
      ...(both ? { to, ...(elsewhere ? { toOn: end } : {}) } : use ? { for: use } : {}),
      ...(elsewhere || host.speaks() < ONE_MESSAGE ? {} : { act: { ...a, at: { ref: 0 }, ...(both ? { to: { ref: 1 } } : {}) } }), // where it ends in a place of its own is looked at alone
    });
    if ("why" in got) return turn.end && "refused" in got.why && got.why.refused === "not-found" ? { ...got, why: { ...got.why, message: NO_END } } : got;
    const { snap, probe } = got, [first, second] = snap.nodes;
    if (!first || (to && !second)) return { why: refusal("helper") };
    const ours = probe && first.ref === 0 && (!to || second?.ref === 1); // it was asked about these numbers
    return act(job, { ...a, at: { ref: first.ref }, ...(second && to ? { to: { ref: second.ref } } : {}), snap: snap.id } as Act, { set, ...again, ...(ours ? { probe } : {}) });
  }

  /** Where to draw: an element, or the picture of the agent's look. */
  async function placeOf(job: Job, at: Extract<Step, { do: "draw" }>["in"]): Promise<{ snap: Snap; node?: Node } | Stopped> {
    if (isNamed(at)) {
      const got = await find(job, at);
      if ("why" in got) return got;
      const { snap } = got, [node] = snap.nodes;
      return node ? { snap, node } : { why: refusal("helper") };
    }
    if (at && "px" in at) return bad(DRAW_IN_PIXEL);
    const no = await settle(job);
    if (no) return { why: no };
    const snap = host.lookOf(job.turn, job.snap);
    if (!snap) return { why: refusal("see-first") };
    if (!at) return { snap };
    const node = snap.nodes.find((n) => n.ref === at.ref);
    return node ? { snap, node } : bad(`There is no element ${at.ref} in that look.`);
  }

  async function drawing(job: Job, step: Extract<Step, { do: "draw" }>, again: ActOptions): Promise<Stepped> {
    const place = await placeOf(job, step.in);
    if ("why" in place) return place;
    const { snap, node } = place;
    const size: Rect | undefined = node?.frame;
    /** Points of the screen per unit of the numbers sent. */
    const scale = size ? 1 : snap.view ? snap.view.frame.w / snap.view.px[0] : NaN;
    if (!(scale > 0 && Number.isFinite(scale))) return { why: refusal("see-first") };
    const fitted = pathToStrokes(step.path, { box: size ? [0, 0, size.w, size.h] : (step.box ?? null), viewBox: step.viewBox, margin: DRAW_MARGIN, flat: DRAW_FLAT / scale, gap: DRAW_GAP / scale });
    if (!fitted.ok) return bad(fitted.error);
    const ordered = orderStrokes(fitted.strokes, DRAW_NEAR / scale);
    const total = costOf(ordered);
    if (total > DRAW_MAX_MS) return bad(`This drawing has ${fitted.points} points in ${ordered.length} lines and takes ${Math.ceil(total / 1000)} s; at most ${DRAW_MAX_MS / 1000} s fit in one step. Draw it smaller or in parts.`);
    const longest = Math.max(...ordered.map((s) => costOf([s])));
    if (longest > LINE_MAX_MS) return bad(`One line of this drawing takes ${Math.ceil(longest / 1000)} s; at most ${LINE_MAX_MS / 1000} s fit in one line. Lift the pen in between (a new M in the path).`);
    const parts = partsOf(ordered).map((strokes) => ({ strokes, timeoutMs: Math.max(ACT_MS, helperMs(strokes) + HELPER_EXTRA_MS) }));
    return act(job, { verb: "draw", snap: snap.id, ...(node ? { at: { ref: node.ref } } : {}), strokes: ordered }, { send: { gapMs: DRAW_GAP_MS, parts }, ...again });
  }

  async function pause(job: Job, ms: number): Promise<Stepped> {
    const end = deps.now() + ms;
    for (;;) {
      const no = ended(job);
      if (no) return { why: no };
      const left = Math.min(end, job.until) - deps.now();
      if (left <= 0) return {};
      await sleep(left);
    }
  }

  async function app(job: Job, wanted: string): Promise<Stepped> {
    const { turn } = job;
    const want = plainName(wanted);
    /** `name` is the program's own; what the agent wrote is not recorded. */
    const log = (decision: "allow" | "deny", name?: string, note?: Reason) => deps.audit({ verb: "app", decision, agent: turn.agent, ...(name ? { app: name } : {}), ...(note ? { note } : {}) });
    const before = await front(turn);
    if ("no" in before && NO_APP_NOW.has(before.no.refused)) return { why: before.no };
    const now = "front" in before ? before.front : null;
    const never = (name: string): Stopped => {
      log("deny", name, "never");
      return { why: refusal("never") };
    };
    const stay = (to: Front): Stepped => {
      const no = ended(job);
      if (no) return { why: no };
      if (neverApp(to.bundleId, to.app)) return never(to.app);
      bindTo(job, to);
      log("allow", to.app);
      return { note: "already in front" };
    };
    if (now && (plainName(now.app) === want || now.bundleId.toLowerCase() === want)) return stay(now);
    let it: FoundApp;
    try {
      it = await host.cuttable(deps.findApp(wanted));
    } catch (err) {
      const no = ended(job); // a Stop cuts the search
      if (no) return { why: no };
      log("deny", undefined, "other-app");
      console.error(`desktop: ${errorText(err)}`);
      return { why: { ...refusal("other-app"), message: `The app could not be looked up: ${errorText(err)}.` } };
    }
    if ("similar" in it) {
      log("deny", undefined, "bad-input");
      return bad(`There is no app "${wanted}" on this Mac.${it.similar.length ? ` Similar: ${it.similar.join(", ")}.` : ""}`);
    }
    if (neverApp(it.bundleId, it.name)) return never(it.name);
    if (now?.bundleId === it.bundleId) return stay(now);
    const no = ended(job);
    if (no) return { why: no };
    host.show(turn, "app", it.name, it.name);
    job.stirred = true;
    let ran: boolean | null;
    try {
      ran = await host.cuttable(host.tidy.ran(job, it.bundleId));
      const no = ended(job);
      if (no) return { why: no };
      await host.cuttable(deps.openApp(it.path));
      log("allow", it.name);
    } catch (err) {
      const no = ended(job); // a Stop cuts the wait; the app may still come
      log("allow", it.name, no?.refused ?? "other-app");
      if (no) return { why: no };
      console.error(`desktop: ${errorText(err)}`);
      return { why: { ...refusal("other-app"), message: `${it.name} could not be opened.` } };
    }
    for (const end = deps.now() + APP_WAIT_MS; ; ) {
      const no = ended(job);
      if (no) return { why: no };
      const got = await front(turn);
      if ("no" in got && NO_APP_NOW.has(got.no.refused)) return { why: got.no };
      if ("front" in got && got.front.bundleId === it.bundleId) {
        const no = ended(job);
        if (no) return { why: no };
        bindTo(job, got.front);
        return host.tidy.came(job, got.front, ran);
      }
      if (deps.now() >= end) return { why: { ...refusal("other-app"), message: `${it.name} did not come to the front within ${APP_WAIT_MS / 1000} s.` } };
      await sleep(APP_POLL_MS);
    }
  }

  const untouched = (r: Stepped): boolean => "why" in r && "refused" in r.why && r.why.refused === "changed" && !r.why.began;

  /** What has a name of its own may lie elsewhere by now: found and acted on once more. So is an Open or Save window. A number or pixel belongs to the agent's own look. */
  async function twice(job: Job, { claim }: Step, unique: boolean, go: (again: ActOptions) => Promise<Stepped>): Promise<Stepped> {
    const again: ActOptions = { unique, first: {}, claim };
    const r = await go(again);
    return unique && untouched(r) && !ended(job) ? go(again) : r;
  }

  // ---- places ----

  const place = (job: Job, wanted: Place, raise: boolean, back?: true): Promise<Found | Stopped> => askPlace(host, job.turn, wanted, { raise, ...(back ? { back } : {}), ended: () => ended(job), sleep });

  /** The pinned window is gone from its program, and not only for a moment. */
  async function hasClosed(turn: Turn): Promise<boolean> {
    for (let again = false; ; again = true) {
      try {
        await host.request("front", pinned(turn));
        return false;
      } catch (err) {
        if (!(err instanceof HelperError) || err.code !== "changed") return false; // the step itself finds out what is wrong
      }
      if (again) return true;
      await sleep(CLOSED_AGAIN_MS);
    }
  }

  /** Behind: when the window a step named has closed, the list works in the one before it again. */
  async function goBack(job: Job): Promise<boolean> {
    let went = false;
    while (job.back?.length && (await hasClosed(job.turn))) {
      bindTo(job, job.back.pop()!);
      went = true;
    }
    return went;
  }

  /** Binds to the window in front, or the one the list was given; after something sent it is waited for until it is still. Unless the step named one, never another than its agent was shown. */
  async function bindNow(job: Job, named: boolean): Promise<Refusal | null> {
    const late = job.stirred;
    const moving = await settle(job);
    if (moving && moving.refused !== "changed") return moving; // the window from before may be gone, which is no fault here
    const got = await front(job.turn);
    if ("no" in got) return got.no;
    const { bundleId, windowId } = got.front, { shown, turn } = job;
    // Behind, `behind` itself may have named another program than the look was about.
    const unseen = !named && shown && windowId !== shown.windowId && (turn.behind === undefined || bundleId === shown.bundleId);
    const no = ended(job) ?? ((late || unseen) && neverApp(bundleId, got.front.app) ? refusal("never") : unseen ? refusal("see-first") : null);
    if (!no) bindTo(job, got.front);
    return no;
  }

  /** From here on the list works in this window. In front it comes to the front, behind only the pin changes. */
  async function toWindow(job: Job, wanted: Place, back?: true): Promise<Stopped | null> {
    const { turn, bound } = job;
    const moving = await settle(job);
    if (moving && moving.refused !== "changed") return { why: moving };
    const got = await place(job, wanted, turn.behind === undefined, back);
    if ("why" in got) return got;
    const to = got.front;
    const other = bound?.pid !== to.pid || bound.windowId !== to.windowId;
    if (other && turn.behind !== undefined && bound) (job.back ??= []).push(bound);
    if (other && turn.behind === undefined) {
      host.show(turn, "app", to.app, to.app);
      deps.audit({ verb: "app", decision: "allow", agent: turn.agent, app: to.app, place: "window" });
      job.stirred = true;
    }
    bindTo(job, to);
    return null;
  }

  /** `window front`: the window at work, also when it is minimised or another program came over it. */
  async function toFront(job: Job, back: Front): Promise<Stepped> {
    const got = await front(job.turn);
    if ("no" in got && NO_APP_NOW.has(got.no.refused)) return { why: got.no };
    if ("front" in got && got.front.pid === back.pid && got.front.windowId === back.windowId) return { note: "already in front" };
    if (!tidy(back.title)) return bad("The window at work has no title. Bring its program to the front with app.");
    return (await toWindow(job, { at: "window", title: back.title }, true)) ?? {};
  }

  /** One step in a place of macOS itself. The window at work stays the one at work. */
  async function inZone(job: Job, step: Exclude<Step, { do: "app" | "front" }>, zone: Zone): Promise<Stepped> {
    const { turn } = job;
    const got = await place(job, { at: zone }, false);
    if ("why" in got) return got;
    const { pid, app: name } = turn;
    turn.on = got.on;
    turn.pid = zone === "menubar" ? undefined : got.on.pid; // each icon there belongs to a program of its own
    turn.app = ZONE_NAME[zone];
    try {
      const r = await doStep(job, step);
      const missing = "why" in r && "refused" in r.why && r.why.refused === "not-found";
      return missing && !turn.end ? { ...r, why: { ...refusal("not-found"), message: missingIn(zone) } } : r;
    } finally {
      delete turn.on;
      turn.pid = pid;
      turn.app = name;
    }
  }

  async function inWindow(job: Job, step: Exclude<Step, { do: "app" }>, ahead: Step[] = []): Promise<Stepped> {
    const named = step.place && !isZone(step.place.at) ? step.place : job.due;
    delete job.due;
    await goBack(job);
    if (!job.bound && !(named && job.turn.behind === undefined)) {
      const no = await bindNow(job, named !== undefined);
      if (no) return { why: no };
    }
    const no = named ? await toWindow(job, named, step.do === "front" ? true : undefined) : null;
    if (no) return no;
    if (step.do === "front") return named ? {} : toFront(job, job.bound!);
    const reuse = await host.tidy.reuse(job, step, ahead);
    if (reuse && "done" in reuse) return reuse.done;
    const r = await doStep(job, reuse?.send ?? step);
    if (reuse && !("why" in r)) return { ...r, note: reuse.note };
    if (!untouched(r) || ended(job)) return r;
    // Another program in front is told as that: the way on is another one.
    const got = await front(job.turn);
    if ("no" in got) return got.no.refused === "away" ? { why: got.no } : r;
    return got.front.pid !== job.turn.pid ? { why: refusal("other-app") } : r;
  }

  /** A drag from one place into another. Its end comes to the front first and its start over it, so that both can be seen; then the list works where it ended. */
  async function across(job: Job, step: Extract<Step, { do: "act" }>, wanted: Place): Promise<Stepped> {
    const { turn } = job, start = step.place!;
    delete job.due;
    let to: Front | null = null;
    if (isZone(wanted.at)) {
      const got = await place(job, wanted, false);
      if ("why" in got) return got;
      job.end = got.on;
    } else {
      const no = await toWindow(job, wanted);
      if (no) return no;
      to = job.bound!;
      job.end = { at: "window", pid: to.pid, windowId: to.windowId };
    }
    try {
      const r = isZone(start.at) ? await inZone(job, step, start.at) : await inWindow(job, step);
      if (!("why" in r) && to && !isZone(start.at) && turn.end) {
        bindTo(job, to);
        job.due = wanted;
      }
      return r;
    } finally {
      delete job.end;
      delete turn.end;
    }
  }

  /** Waits for the program that a click in the Dock or Enter in Spotlight opens, and works there from then on. The step itself is done. */
  async function arrive(job: Job, { kind, app: name, bundleId }: Opens): Promise<string | undefined> {
    const id = kind === "folder" ? FINDER_ID : bundleId;
    for (const end = deps.now() + APP_WAIT_MS; !ended(job); ) {
      const got = await front(job.turn);
      if ("no" in got && NO_APP_NOW.has(got.no.refused)) return;
      if ("front" in got && isIt(got.front, id, name) && got.front.owner?.bundleId.toLowerCase() !== SPOTLIGHT_ID) {
        if (!ended(job) && !neverApp(got.front.bundleId, got.front.app)) bindTo(job, got.front);
        return;
      }
      if (deps.now() >= end) return `sent; ${kind === "folder" ? "Finder" : (name ?? "the program")} did not come to the front within ${APP_WAIT_MS / 1000} s`;
      await sleep(APP_POLL_MS);
    }
  }

  /** After a step that may bring up anything: another window in front than before it is where it led, and the list works there from then on. One that comes later is not the step's. */
  async function led(job: Job, from: Front | null | undefined): Promise<void> {
    if (from === undefined) return;
    const moving = await settle(job);
    if (moving && moving.refused !== "changed") return;
    const got = await front(job.turn);
    if ("no" in got || ended(job)) return;
    const to = got.front;
    if (to.pid === from?.pid && to.windowId === from.windowId) return;
    if (!neverApp(to.bundleId, to.app)) bindTo(job, to);
    else if (!job.bound) job.shown ??= UNSEEN; // it led somewhere, so "any window" is over
  }

  /** The whole text of an element, or of what is at work. No act and no question; the text is only handed on. */
  async function reading(job: Job, step: Extract<Step, { do: "read" }>): Promise<Stepped> {
    const { turn } = job;
    const { at, from } = step;
    const room = Math.min(READ_MAX, READ_LIST_MAX - (job.read ?? 0));
    if (room <= 0) return { why: { ...refusal("bad-input"), message: READ_FULL } };
    const no = await settle(job);
    if (no) return { why: no };
    const log = (decision: "allow" | "deny", note?: Reason) =>
      deps.audit({ verb: "read", decision, agent: turn.agent, app: turn.app, ...(turn.on && isZone(turn.on.at) ? { place: turn.on.at } : {}), ...(note ? { note } : {}) });
    const deny = (why: Refusal): Stopped => {
      if (why.refused === "never" || why.refused === "secure") log("deny", why.refused);
      return { why };
    };
    // A place of macOS is the helper's to judge. A window is asked for anew: another program may have come to the front.
    if (!turn.on || !isZone(turn.on.at)) {
      const got = await front(turn);
      if ("no" in got) return { why: got.no };
      const { front: now } = got;
      if (isNeverWindow(now) || (now.owner && neverApp(now.owner.bundleId, now.owner.app))) return deny(refusal("never"));
      if (turn.pid !== undefined && now.pid !== turn.pid) return { why: refusal("other-app") };
    }
    let spot: { named?: Named; at?: Point; snap?: string } = {};
    if (isNamed(at)) spot = { named: at };
    else if (at && "ref" in at) {
      const snap = host.lookOf(turn, job.snap);
      if (!snap) return { why: refusal("see-first") };
      const node = snap.nodes.find((n) => n.ref === at.ref);
      if (!node) return bad(`There is no element ${at.ref} in that look.`);
      if (node.secure) return deny(refusal("secure"));
      spot = { at, snap: snap.id };
    }
    const gone = ended(job);
    if (gone) return { why: gone };
    host.show(turn, "read", isNamed(at) && turn.on?.at !== "notifications" ? at.name : "", turn.app ?? "");
    let got: ReadAnswer;
    try {
      got = await host.request<ReadAnswer>("read", { ...spot, ...(from === undefined ? {} : { from }), ...pinned(turn) });
    } catch (err) {
      return deny(host.failed("read", err, turn));
    }
    const over = ended(job);
    if (over) return { why: over };
    if (typeof got?.text !== "string") {
      console.error("desktop: read: the helper's answer could not be read");
      return { why: refusal("helper") };
    }
    const raw = cutUnits(got.text, room);
    const more = (Number.isSafeInteger(got.more) && got.more! > 0 ? got.more! : 0) + got.text.length - raw.length;
    job.read = (job.read ?? 0) + raw.length;
    log("allow");
    return { text: plainText(raw), ...(more ? { more, again: writeRead(step, (from ?? 0) + raw.length) } : {}) };
  }

  async function doStep(job: Job, step: Exclude<Step, { do: "app" | "front" }>): Promise<Stepped> {
    switch (step.do) {
      case "read": return reading(job, step);
      case "act": return twice(job, step, step.act.verb === "file" || ("at" in step.act && isUnique(step.act.at, ...("to" in step.act ? [step.act.to] : []))), (again) => acting(job, step, again));
      case "draw": return twice(job, step, isUnique(step.in), (again) => drawing(job, step, again));
      case "pause": return pause(job, step.ms);
      case "wait": {
        host.show(job.turn, "wait", job.turn.on?.at === "notifications" ? "" : step.for.name, job.turn.app ?? "");
        const got = await find(job, step.for, { ms: step.ms, still: true, ...(step.gone ? { gone: true } : { any: true }) });
        if ("why" in got) return got;
        const seen = got.snap.nodes[0];
        if (seen?.role === "AXWindow") return { note: `found in the window's title ${JSON.stringify(cut(tidy(seen.name), FOUND_CUT))}` };
        return seen && bareName(seen.name) !== bareName(step.for.name) ? { note: foundText(seen, step.for.kind) } : {};
      }
    }
  }

  /** Every notification, wherever the list works: no window is looked for, raised or bound, and the steps after it go on where they were. */
  async function clearing(job: Job): Promise<Stepped> {
    const no = ended(job);
    if (no) return { why: no };
    const r = await host.act(job.turn, { verb: "clear", snap: "notifications" });
    return r.ok ? { note: r.note } : { why: r };
  }

  /** One step. Its place, the rules and the Mac's state are looked at anew, whatever the step before it found. `ahead`: the steps after it. */
  async function step(job: Job, s: Step, ahead: Step[]): Promise<Stepped> {
    if (job.due || !writesOn(s)) delete job.wrote;
    if (s.do === "app") {
      delete job.due;
      return app(job, s.name);
    }
    if (s.do === "act" && s.act.verb === "clear") return clearing(job);
    if (s.do === "act" && s.end) return across(job, s, s.end);
    const zone = zoneOf(s, host.lookedOn(job.turn, job.snap));
    const r = zone && s.do !== "front" ? await inZone(job, s, zone) : await inWindow(job, s, ahead);
    if ("why" in r || !r.comes) return r;
    const note = r.comes === "any" ? await led(job, r.from) : await arrive(job, r.comes.opens);
    return note ? { ...r, note } : r;
  }

  /** For a single look: from here on the turn is about this place. */
  async function openPlace(turn: Turn, wanted: Place, until: number): Promise<Refusal | null> {
    const no = turn.behind === undefined ? null : await bind(turn);
    if (no) return no;
    const job: Job = { turn, bound: null, shown: null, stirred: false, until };
    if (!isZone(wanted.at)) {
      const stopped = await toWindow(job, wanted);
      return stopped && "refused" in stopped.why ? stopped.why : null;
    }
    const got = await place(job, wanted, false);
    if ("why" in got) return got.why as Refusal; // a place is never held for a question
    turn.on = got.on;
    return null;
  }

  return { step, front, bind, settle, filled, ended, goBack, openPlace };
}

const costOf = (strokes: Strokes) => strokes.reduce((ms, s) => ms + s.length * POINT_MS + STROKE_MS, 0);

/** When the helper itself gives up on a part: `drawingMs` in native/desktop/Draw.swift, the same formula. */
const helperMs = (strokes: Strokes) => Math.min(110_000, strokes.reduce((ms, s) => ms + s.length * (DRAW_GAP_MS + 9) + 300, 3_000));

/** Whole strokes in parts of about PART_MS, so that Stop and the progress work as for any step. */
function partsOf(strokes: Strokes): Strokes[] {
  const parts: Strokes[] = [];
  let ms = 0;
  for (const stroke of strokes) {
    const cost = costOf([stroke]);
    if (parts.length && ms + cost <= PART_MS) parts.at(-1)!.push(stroke);
    else {
      parts.push([stroke]);
      ms = 0;
    }
    ms += cost;
  }
  return parts;
}
