import { HelperError, type HelperMethod } from "../desktop/desktop.client.ts";
import { judge, neverApp } from "../desktop/desktop.gate.ts";
import { cut, kindOf } from "../desktop/desktop.look.ts";
import { orderStrokes } from "../desktop/desktop.order.ts";
import { pathToStrokes } from "../desktop/desktop.path.ts";
import type { Act, ActResult, Agent, DesktopStatus, Kind, Named, Node, Point, Reason, Rect, Snap, Spot, Step } from "../desktop/desktop.types.ts";
import { STAYED_TEXT, tidy, unsureText } from "../desktop/desktop.words.ts";
import { type FoundApp, plainName } from "./desktop.apps.ts";
import { type BrokerDeps, errorText } from "./desktop.deps.ts";
import { refusal, type Refusal } from "./desktop.say.ts";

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
  /** The name of the program it works in; of one behind from the start, as the agent wrote it until it is found. */
  app?: string;
}
/** What every request about the window says besides; nothing for the window in front. */
export const pinned = ({ behind }: Turn): { behind?: Turn["behind"] } => (behind === undefined ? {} : { behind });
export interface ActOptions {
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
}
export type NotDone = Exclude<ActResult, { ok: true }>;
/** note: it was not needed. unseen: it went out, and the helper saw nothing change. unconfirmed: it went out, and an older helper, which does not look, had no yes of the program. */
export type Acted = { ok: true; typed?: number; note?: string; unseen?: true; unconfirmed?: true; proof?: string } | NotDone;
type Strokes = [number, number][][];
export type Near = NonNullable<HelperError["near"]>;
export interface Front { pid: number; app: string; bundleId: string; title: string; windowId: number }

/** What a step needs of the broker. */
export interface StepHost {
  deps: Pick<BrokerDeps, "now" | "after" | "audit" | "findApp" | "openApp">;
  recheck(turn: Turn): Refusal | null;
  request<T>(m: HelperMethod, fields: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  /** A wait that Stop ends at once. */
  cuttable<T>(work: Promise<T>): Promise<T>;
  failed(m: HelperMethod, err: unknown, turn: Turn): Refusal;
  act(turn: Turn, act: Act, options?: ActOptions): Promise<Acted>;
  /** The agent's own look with this id, while it is the last one and good for this turn. */
  lookOf(turn: Turn, id: string | undefined): Snap | null;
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
  /** The program it works in, from its first step on. */
  bound: Front | null;
  /** Something was sent that may still move the screen. */
  stirred: boolean;
  /** When its time is over. */
  until: number;
}
export type Stopped = { why: NotDone; near?: Near };
export type Stepped = { note?: string; proof?: string } | Stopped;

export const RUN_MAX_MS = 120_000;
const FIND_MS = 2_500, SETTLE_MS = 1_000;
/** Characters of a found name in a step's note. */
const FOUND_CUT = 120;
const APP_WAIT_MS = 5_000, APP_POLL_MS = 100;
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
const MIXED_DRAG = "Give both ends of a drag by name, or both by number or pixel.";
const DRAW_IN_PIXEL = "Draw in a name or an element number, or use at x,y,w,h.";
const TOO_LONG = `The list took more than ${RUN_MAX_MS / 1000} s.`;

/** A later look may still find it. */
const MAY_COME: ReadonlySet<Reason> = new Set<Reason>(["not-found", "ambiguous", "covered", "disabled"]);
/** What the helper says when a wait for something to go is not over (`search` in native/desktop/Sight.swift). Its other `changed`, such as a closed window, end a step. */
export const STILL_THERE = "It is still there.";
/** Opening another app does not help against these. */
const NO_APP_NOW: ReadonlySet<Reason> = new Set<Reason>(["off", "unsupported", "permission", "locked", "paused", "asking", "stopped", "helper"]);

const isNamed = (at: Point | Named | undefined): at is Named => at !== undefined && "name" in at;
/** All of these are names that only one thing has; "Archive #2" is another one once the list has moved. */
const isUnique = (...places: (Spot | undefined)[]) => places.every((at) => isNamed(at) && at.nth === undefined);
/** The helper answers `{}` when what was to go is gone: there is nothing to act on. */
const GONE = { id: "", nodes: [] as Node[] } as Snap;
/** Names compared as the helper does: `plainName` in native/desktop/Find.swift. */
const bareName = (s: string) => tidy(s.replace(/[:*…\s]+$/u, "")).toLowerCase();
const foundText = (node: Node, kind?: Kind) => `found ${kind ?? kindOf(node)} ${JSON.stringify(cut(tidy(node.name), FOUND_CUT))}`;
const bad = (what: string): Stopped => ({ why: refusal("bad-input", { what }) });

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

  /** Looks for it; `still`: without scrolling; `any`: for a wait only, its beginning or one of several will do. The window is asked for anew, a step before may have changed its page. */
  async function find(job: Job, named: Named, { ms = FIND_MS, still = false, ...more }: { ms?: number; still?: boolean; to?: Named; gone?: true; any?: true } = {}): Promise<Snap | Stopped> {
    let scroll = false;
    if (!still) {
      const got = await front(job.turn);
      const no = "no" in got ? got.no : ended(job);
      if (no) return { why: no };
      scroll = "front" in got && mayScroll(job.turn.agent, got.front);
    }
    for (let left = Math.min(ms, job.until - deps.now()); ; ) {
      const wait = Math.min(FIND_MS, left);
      left -= wait;
      let last: Stopped | null = null;
      try {
        const { snap } = await host.request<{ snap: Snap }>("find", { named, ...more, wait, scroll, pid: job.turn.pid, ...pinned(job.turn) });
        const no = ended(job);
        if (no) return { why: no };
        if (more.gone) return GONE;
        host.found(job.turn, snap.id);
        return snap;
      } catch (err) {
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
    const r = await host.act(job.turn, a, options);
    if (!r.ok) return { why: r };
    if (r.note) return { note: r.note };
    if (a.verb !== "hover") job.stirred = true;
    const unsure = unsureText(r);
    return { ...(unsure ? { note: `sent; ${unsure}` } : {}), ...(r.proof === undefined ? {} : { proof: r.proof }) };
  }

  async function acting(job: Job, { act: a, set }: Extract<Step, { do: "act" }>, again: ActOptions): Promise<Stepped> {
    const at = "at" in a ? a.at : undefined, to = "to" in a ? a.to : undefined;
    if (at === undefined) return act(job, { ...a, snap: host.newest(job.turn) ?? "" } as Act, { relook: true });
    if (to !== undefined && isNamed(at) !== isNamed(to)) return bad(MIXED_DRAG);
    if (!isNamed(at)) {
      const no = await settle(job);
      return no ? { why: no } : act(job, { ...a, snap: job.snap ?? "" } as Act, { set });
    }
    const got = await find(job, at, isNamed(to) ? { to } : {});
    if ("why" in got) return got;
    const [first, second] = got.nodes;
    if (!first || (to && !second)) return { why: refusal("helper") };
    return act(job, { ...a, at: { ref: first.ref }, ...(second && to ? { to: { ref: second.ref } } : {}), snap: got.id } as Act, { set, ...again });
  }

  /** Where to draw: an element, or the picture of the agent's look. */
  async function placeOf(job: Job, at: Extract<Step, { do: "draw" }>["in"]): Promise<{ snap: Snap; node?: Node } | Stopped> {
    if (isNamed(at)) {
      const got = await find(job, at);
      if ("why" in got) return got;
      return got.nodes[0] ? { snap: got, node: got.nodes[0] } : { why: refusal("helper") };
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
    try {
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
        return {};
      }
      if (deps.now() >= end) return { why: { ...refusal("other-app"), message: `${it.name} did not come to the front within ${APP_WAIT_MS / 1000} s.` } };
      await sleep(APP_POLL_MS);
    }
  }

  const untouched = (r: Stepped): boolean => "why" in r && "refused" in r.why && r.why.refused === "changed" && !r.why.began;

  /** What has a name of its own may lie elsewhere by now: found and acted on once more. A number or pixel belongs to the agent's own look. */
  async function twice(job: Job, unique: boolean, go: (again: ActOptions) => Promise<Stepped>): Promise<Stepped> {
    const again: ActOptions = { unique, first: {} };
    const r = await go(again);
    return unique && untouched(r) && !ended(job) ? go(again) : r;
  }

  async function doStep(job: Job, step: Exclude<Step, { do: "app" }>): Promise<Stepped> {
    switch (step.do) {
      case "act": return twice(job, "at" in step.act && isUnique(step.act.at, ...("to" in step.act ? [step.act.to] : [])), (again) => acting(job, step, again));
      case "draw": return twice(job, isUnique(step.in), (again) => drawing(job, step, again));
      case "pause": return pause(job, step.ms);
      case "wait": {
        host.show(job.turn, "wait", step.for.name, job.bound!.app);
        const got = await find(job, step.for, { ms: step.ms, still: true, ...(step.gone ? { gone: true } : { any: true }) });
        if ("why" in got) return got;
        const seen = got.nodes[0];
        return seen && bareName(seen.name) !== bareName(step.for.name) ? { note: foundText(seen, step.for.kind) } : {};
      }
    }
  }

  /** One step. Its place, the rules and the Mac's state are looked at anew, whatever the step before it found. */
  async function step(job: Job, s: Step): Promise<Stepped> {
    if (s.do === "app") return app(job, s.name);
    if (!job.bound) {
      const got = await front(job.turn);
      const no = "no" in got ? got.no : ended(job);
      if (no) return { why: no };
      if ("front" in got) bindTo(job, got.front);
    }
    const r = await doStep(job, s);
    if (!untouched(r) || ended(job)) return r;
    // Another program in front is told as that: the way on is another one.
    const got = await front(job.turn);
    if ("no" in got) return got.no.refused === "away" ? { why: got.no } : r;
    return got.front.pid !== job.turn.pid ? { why: refusal("other-app") } : r;
  }

  return { step, front, bind, bindTo, settle, ended };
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
