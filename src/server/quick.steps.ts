import { withNeeds } from "../desktop/desktop.controls.ts";
import { badSteps, BROWSER_IDS } from "../desktop/desktop.gate.ts";
import { lookText } from "../desktop/desktop.look.ts";
import { opener } from "../desktop/desktop.opened.ts";
import { parseSteps } from "../desktop/desktop.steps.ts";
import { type ActResult, type Agent, type AgentCall, type Reason, type Shown, type Snap, type Step, UNSEEN } from "../desktop/desktop.types.ts";
import { isClearedText } from "../desktop/desktop.words.ts";
import type { QuickWhy } from "../voice/quick.types.ts";
import type { QuickScreen } from "../voice/quick.words.ts";
import { plainName } from "./desktop.apps.ts";
import { ended as notRunning } from "./desktop.away.ts";
import type { DesktopBroker } from "./desktop.broker.ts";
import { errorText } from "./desktop.deps.ts";
import { endsOrder, readLines, WAS_BEHIND } from "./quick.lines.ts";

// Step lines of a quick order, run through the desktop broker as they arrive: the first at once, later ones gathered into one
// list. The broker decides everything about the Mac; this only sends, waits and tells what was done.

/** `behind`: seen in a program that need not be in front. `window`: for the broker only, never in a prompt, a log or an answer. */
export interface SeenScreen extends QuickScreen { app?: string; behind?: true; browser?: true; window?: Shown }
/** Step texts. unsure: sent, or begun, with nothing to show it worked. failed: the one that stopped the list, begun or not; or null.
 *  why: it ended the order (`endsOrder`), or only this round. because: the same for the session, in more words; it may hold text of the screen. begun: `failed` may have happened.
 *  app: the program of the last steps, when known. gone: the program to work in behind is not running. */
export interface QuickRound { did: string[]; unsure: string[]; left: string[]; failed: string | null; why: QuickWhy | null; because?: string; begun?: true; who: string | null; screen: SeenScreen | null; app?: string; gone?: string }
/** What the session is shown after a list. picture: base64, for the session alone. blind: there is no window to read, and `screen` only says so.
 *  gone: as in QuickRound. */
export interface QuickSight { screen: SeenScreen; picture?: string; blind?: true; gone?: string }
/** `behind`: the program a typed order works in while the page he types in stays in front. `window`: as `shown` in AgentCall, of the screen in the session's prompt.
 *  words: what he said, as it is known now; for the broker only, which asks him less for what he ordered himself. */
export interface QuickOrderHow { typed?: true; behind?: string; window?: Shown | null; words?: () => string }
export interface QuickOrder {
  /** Lines added after one failed are left, until the round is over. */
  add(line: string): void;
  /** `over`: no line of this round follows, so one that is held goes now. */
  rest(over?: boolean): Promise<QuickRound>;
  /** No line may go now: what is queued waits for the lines after it. */
  holds(): boolean;
  /** The screen after the last list, with a picture: the places of the next lines belong to it. Null: nothing can be seen. */
  look(): Promise<QuickSight | null>;
  end(): Promise<QuickRound>;
  cancel(): Promise<QuickRound>;
}
export interface QuickStepsDeps {
  broker: Pick<DesktopBroker, "agent" | "view">;
  mac(): string;
  after(ms: number, fn: () => void): () => void;
  /** Whose steps they are; missing: the quick agent. Any other keeps the Mac afterwards, as after its own `desktop do`. */
  agent?: Agent;
  /** How long a list waits for the owner, another agent or its window; missing: `WAIT_MAX_MS`. Without `agent` only one that began waits. */
  waitMs?: number;
  /** The caller looks itself after its lists, with `look()`: then no list takes a last look, and that one waits until the window stands still. */
  ownLook?: true;
}

export const QUICK_AGENT: Agent = { id: "quick-voice", name: "Voice" };
const POLL_MS = 2_000, AWAY_POLL_MS = 1_000, WAIT_MAX_MS = 120_000;
/** He just typed the order: his hand may still move when its first step comes. */
const HAND_MAX_MS = 15_000;
/** Refused behind for one of these, a list does not go in front instead. */
const NOT_IN_FRONT: ReadonlySet<Reason> = new Set(["off", "unsupported", "permission", "busy", "locked", "stopped", "denied", "never", "secure", "paused", "asking", "see-first"]);
/** So many lines after the one that opens a tab tell whether an open tab will do: its address, and Enter. */
const TAB_NEEDS = 2;
/** How long a cancelled call may still take to answer with what it did. */
const GRACE_MS = 500;
const WAITABLE: ReadonlySet<Reason> = new Set(["busy", "paused", "asking", "locked", "away"]);
const NO_WINDOW = "(no window can be read there now)";

type NotDone = Exclude<ActResult, { ok: true }>;
const reasonOf = (no: NotDone): Reason => ("held" in no ? "asking" : no.refused);
/** A window that only a step named does not come back by waiting. */
const waitable = (no: NotDone) => "held" in no || (WAITABLE.has(no.refused) && !no.elsewhere);

/** `look`: null when nothing can be seen, "gone" when `behind` is not running. */
export function createQuickSteps(d: QuickStepsDeps): { look(behind?: string): Promise<SeenScreen | "gone" | null>; order(how?: QuickOrderHow): QuickOrder } {
  const AGENT = d.agent ?? QUICK_AGENT;
  /** Orders that may hold the Mac: a look must not release it under them. All use one agent. */
  let holding = 0;

  const screenOf = (snap: Snap, behind?: string): SeenScreen => ({
    mac: d.mac(), text: lookText(snap, null), app: behind ?? snap.app, window: { bundleId: snap.bundleId, windowId: snap.windowId },
    ...(behind === undefined ? {} : { behind: true }), ...(BROWSER_IDS.has(snap.bundleId?.toLowerCase()) ? { browser: true } : {}),
  });
  const otherUser = (): string | null => {
    const user = d.broker.view().user;
    return user && user.id !== AGENT.id ? user.name : null;
  };
  async function release(): Promise<void> {
    if (d.agent) return;
    try {
      await d.broker.agent({ agent: AGENT, do: "release" });
    } catch (err) {
      console.error(`quick steps: release: ${errorText(err)}`);
    }
  }

  async function look(behind?: string): Promise<SeenScreen | "gone" | null> {
    let asked = false;
    try {
      const { state, grants, user } = d.broker.view();
      // Before the helper's first answer the view says needs-grant with no grant: the broker finds out, and refuses if so.
      if (user || !(state === "ready" || (state === "needs-grant" && !grants.ax && !grants.screen))) return null;
      asked = true;
      const got = await d.broker.agent({ agent: AGENT, do: "see", image: false, ...(behind === undefined ? {} : { behind }) });
      if (!got.ok) return behind !== undefined && "message" in got && notRunning(got) ? "gone" : null;
      return got.snap ? screenOf(got.snap, behind) : null;
    } catch (err) {
      console.error(`quick steps: look: ${errorText(err)}`);
      return null;
    } finally {
      if (asked && !holding) await release();
    }
  }

  function order(how: QuickOrderHow = {}): QuickOrder {
    const abort = new AbortController();
    const queue: string[] = [];
    /** Undefined: in front, for the rest of the order. */
    let behind = how.behind;
    /** The window the session was shown last. */
    let window = how.window;
    /** No line of this round was taken yet. */
    let leading = true;
    /** No line of this round follows. */
    let complete = false;
    /** Where the last list went that went through since the session was last shown the window: one in the same place goes on with it. */
    let went: "front" | "behind" | null = null;
    let app: string | undefined, gone: string | undefined;
    /** A step of this order may have happened. */
    let moved = false;
    let did: string[] = [], unsure: string[] = [], left: string[] = [];
    let why: QuickWhy | null = null, who: string | null = null, screen: SeenScreen | null = null;
    /** Why this round stopped, while the order can go on. */
    let stuck: QuickWhy | null = null;
    let because: string | undefined, begun: true | undefined;
    /** The look whose picture the session was shown last. */
    let shown: string | undefined;
    let failed: string | null = null, at: string | null = null; // at: where the list under way last stopped
    let used = false, released = false, started = false, closed = false, ended = false;
    let running = false, idle: Promise<void> = Promise.resolve();
    let inflight: Promise<unknown> | null = null;
    let settling: Promise<QuickRound> | null = null, final: Promise<QuickRound> | null = null;

    /** Once. A call still on its way may take the Mac again, so then the release follows it. */
    async function free(): Promise<void> {
      if (!used || released) return;
      released = true;
      const go = () => (holding--, release());
      if (inflight) void inflight.then(go, go);
      else await go();
    }

    /** Null: cancelled, and the broker did not answer in time. */
    async function call(c: AgentCall): Promise<ActResult | null> {
      const answer = d.broker.agent(c, abort.signal, how.words);
      inflight = answer;
      const clear = () => void (inflight = null);
      answer.then(clear, clear);
      let stopTimer = () => {};
      let onAbort = () => {};
      const gaveUp = new Promise<null>((resolve) => {
        onAbort = () => void (stopTimer = d.after(GRACE_MS, () => resolve(null)));
        abort.signal.addEventListener("abort", onAbort, { once: true });
      });
      try {
        return await Promise.race([answer, gaveUp]);
      } finally {
        stopTimer();
        abort.signal.removeEventListener("abort", onAbort);
      }
    }

    function sleep(ms: number): Promise<void> {
      return new Promise((resolve) => {
        const wake = () => {
          stopTimer();
          abort.signal.removeEventListener("abort", wake);
          resolve();
        };
        const stopTimer = d.after(ms, wake);
        abort.signal.addEventListener("abort", wake);
      });
    }

    /** One list to its end. `todo` loses what was done; what stays is left. Null: all of it went. "front": refused behind before anything began. */
    async function drive(steps: Step[], todo: Map<number, string>, inside?: string, snap?: string): Promise<QuickWhy | "front" | null> {
      const side = inside === undefined ? "front" : "behind";
      let next: AgentCall = { agent: AGENT, do: "run", steps: withNeeds(steps), ...(snap === undefined ? {} : { snap }), ...(inside === undefined ? {} : { behind: inside }), ...(d.ownLook ? { look: false } : {}), ...(went === side ? { goesOn: true } : window === undefined ? {} : { shown: window }) };
      const all = todo.size;
      let got = 0, waited = 0;
      let waitedFor: Reason | null = null;
      /** Cancelled with the list under way: its first step not yet reported may be happening. */
      const underWay = (): "cancelled" => {
        const [first] = todo;
        if (first) {
          unsure.push(first[1]);
          todo.delete(first[0]);
        }
        return "cancelled";
      };
      for (;;) {
        if (abort.signal.aborted) return "cancelled";
        const r = await call(next);
        if (!r) return underWay();
        let no: NotDone;
        if (r.ok) {
          const run = r.run;
          if (!run) return "helper";
          started = true;
          got += run.done.length;
          if (run.done.length) moved = true;
          for (const { line, note } of run.done) {
            const text = todo.get(line);
            if (text === undefined) continue;
            todo.delete(line);
            if (isClearedText(note)) did.push(`${text} (${note!.slice(0, -1)})`); // how many is the answer
            else (note?.startsWith("sent") ? unsure : did).push(text);
          }
          if (run.more) {
            if (abort.signal.aborted) return underWay();
            next = { agent: AGENT, do: "more", run: run.id, after: got };
            continue;
          }
          screen = run.snap ? screenOf(run.snap, inside) : null;
          app = inside ?? run.snap?.app ?? steps.flatMap((s) => (s.do === "app" && !todo.has(s.line) ? [s.name] : [])).at(-1) ?? app;
          at = run.stop ? (todo.get(run.stop.line) ?? null) : null;
          if (run.stop && "refused" in run.stop.why && run.stop.why.began) {
            // It may have happened, so it is not one to send again.
            if (at !== null) unsure.push(at);
            todo.delete(run.stop.line);
            because = run.stop.why.message;
            begun = true;
            return run.stop.why.refused;
          }
          if (abort.signal.aborted) return "cancelled";
          if (!run.stop) {
            went = side;
            return null;
          }
          no = run.stop.why;
        } else {
          if (abort.signal.aborted) return "cancelled";
          // A locked screen drops the broker's rest: what stopped the list says more than "see first".
          if (waitedFor && "refused" in r && r.refused === "see-first") return waitedFor;
          no = r;
        }
        const reason = reasonOf(no);
        because = "message" in no ? no.message : undefined;
        if (inside !== undefined && !went && todo.size === all && "refused" in no && !no.began && !NOT_IN_FRONT.has(reason)) {
          if (notRunning(no)) gone = inside;
          return "front";
        }
        const hand = how.typed && reason === "paused" && !moved;
        if (!waitable(no) || (!started && !hand && !d.agent)) return reason;
        const most = hand ? HAND_MAX_MS : (d.waitMs ?? WAIT_MAX_MS);
        for (;;) {
          const ms = "refused" in no && no.refused === "away" ? AWAY_POLL_MS : POLL_MS;
          if (waited >= most) return reasonOf(no);
          await sleep(ms);
          waited += ms;
          if (abort.signal.aborted) return "cancelled";
          const w = await call({ agent: AGENT, do: "wait" });
          if (!w || abort.signal.aborted) return "cancelled";
          if (w.ok) break;
          if (!waitable(w)) return reasonOf(w);
          no = w;
        }
        got = 0;
        if (!r.ok && next.do === "run") continue; // the list was never taken: a rest would be that of an earlier one
        waitedFor = reasonOf(no);
        next = { agent: AGENT, do: "rest" };
      }
    }

    function fail(reason: QuickWhy): void {
      if (endsOrder(reason)) why ??= reason;
      else stuck ??= reason;
      if (reason === "busy") who = otherUser();
    }

    /** Why nothing may be sent at all. The rest the broker refuses itself. */
    function closedMac(): QuickWhy | null {
      const { state } = d.broker.view();
      if (state === "off" || state === "unsupported" || state === "stopped") return state;
      if (d.agent) return null; // the rest passes by itself, and its list waits for that
      if (state === "locked") return state;
      return otherUser() === null ? null : "busy";
    }

    const opens = (step: Step | undefined): boolean => behind !== undefined && step?.do === "app" && plainName(step.name) === plainName(behind);

    /** One list where it belongs: behind when it can, else in front. Afterwards `todo` holds what is left. */
    async function runList(steps: Step[], todo: Map<number, string>, place: string | null): Promise<QuickWhy | null> {
      const inside = behind;
      if (inside === undefined) return (await drive(steps, todo, undefined, place === null ? undefined : shown)) as QuickWhy | null;
      if (place !== null) {
        // Only the pointer can use a place, and it needs the window in front, where the picture may look different.
        behind = undefined;
        const no = (await drive([{ line: 1, text: `app "${inside}"`, do: "app", name: inside }], new Map())) as QuickWhy | null;
        if (no) return no;
        at = place;
        because = WAS_BEHIND;
        return "see-first";
      }
      const opener = opens(steps[0]) ? steps[0]! : null;
      if (opener && steps.length === 1) return (await drive(steps, todo)) as QuickWhy | null;
      const body = opener ? steps.slice(1) : steps;
      if (!badSteps(body, undefined, inside)) {
        const from = did.length;
        // Behind, the program is not brought forward: its line is done with the first step in it.
        if (opener) todo.delete(opener.line);
        const all = todo.size;
        try {
          const stop = await drive(body, todo, inside);
          if (stop !== "front") return stop;
        } finally {
          if (opener && todo.size < all) did.splice(from, 0, opener.text);
          else if (opener) putFirst(todo, opener);
        }
      }
      behind = undefined;
      // The page he types in is in front: without this the steps would go there.
      const bring: Step = { line: Math.max(...steps.map((s) => s.line)) + 1, text: `app "${inside}"`, do: "app", name: inside };
      return (await drive(steps[0]!.do === "app" ? steps : [bring, ...steps], todo)) as QuickWhy | null;
    }

    /** The step is the first of what is left again. */
    function putFirst(todo: Map<number, string>, step: Step): void {
      const others = [...todo];
      todo.clear();
      for (const [line, text] of [[step.line, step.text] as const, ...others]) todo.set(line, text);
    }

    async function pump(): Promise<void> {
      try {
        for (let n = ready(); n && !why && !stuck; n = ready()) {
          if (!used) {
            const no = closedMac();
            if (no) {
              fail(no);
              break;
            }
            used = true;
            holding++;
          }
          const lines = queue.splice(0, n);
          leading = false;
          screen = null; // how it looked after an earlier list says nothing about this one
          const read = readLines(lines, shown);
          if (!read.ok) {
            left.push(...lines);
            fail("bad-line");
            failed = read.line;
            because = read.because;
            break;
          }
          const todo = new Map(read.steps.map((s) => [s.line, s.text]));
          let stop: QuickWhy | null;
          at = null;
          because = undefined;
          try {
            stop = await runList(read.steps, todo, read.place);
          } catch (err) {
            console.error(`quick steps: run a list of ${read.steps.length}: ${errorText(err)}`);
            stop = "helper";
          }
          if (stop) {
            went = null;
            fail(stop);
            // Refused before the list began, it is the first step that could not be done.
            if (stop !== "cancelled") failed = at ?? (stuck ? ([...todo.values()][0] ?? null) : null);
            left.push(...todo.values());
          }
        }
      } catch (err) {
        console.error(`quick steps: order: ${errorText(err)}`);
        fail("helper");
      } finally {
        running = false; // before any await: a line added now starts its own pump
        if (why || stuck) left.push(...queue.splice(0));
        if (why) await free();
      }
    }

    async function lookAgain(): Promise<QuickSight | null> {
      const inside = behind;
      /** Seen by the last list, without a picture. */
      const before = screen ? { screen } : null;
      shown = undefined;
      went = null;
      try {
        const got = await call({ agent: AGENT, do: "see", image: true, ...(inside === undefined ? {} : { behind: inside }), ...(d.ownLook ? { calm: true } : {}) });
        if (!got) return null; // cancelled
        if (got.ok) {
          if (!got.snap) return before;
          const { image: picture, ...snap } = got.snap;
          screen = screenOf(snap, inside);
          if (picture) shown = snap.id;
          return { screen, ...(picture ? { picture } : {}) };
        }
        if (endsOrder(reasonOf(got))) return before;
        const lost = inside !== undefined && "message" in got && notRunning(got) ? inside : undefined;
        // A window he asked to close is not there any more: that is an answer to his words, and no failure.
        return { screen: { mac: d.mac(), text: lost === undefined ? NO_WINDOW : `(${lost} is not running)` }, blind: true, ...(lost === undefined ? {} : { gone: lost }) };
      } catch (err) {
        console.error(`quick steps: look after a list: ${errorText(err)}`);
        return before;
      }
    }

    /** All who wait at the same time get the same round. */
    function settle(): Promise<QuickRound> {
      return (settling ??= idle.then(() => {
        settling = null;
        const round = { did, unsure, left, failed, why: why ?? stuck, because, begun, who, screen, app, gone };
        gone = undefined;
        did = [];
        unsure = [];
        left = [];
        return round;
      }));
    }

    /** The next lines are another answer, which knows what failed. */
    function nextRound(): void {
      leading = true;
      complete = false;
      stuck = failed = null;
      because = begun = undefined;
    }

    function start(): void {
      if (running || !ready()) return;
      running = true;
      idle = pump();
    }

    const stepOf = (line: string): Step | undefined => {
      const one = parseSteps(line, { readSvg: () => "" });
      return one.ok ? one.steps[0] : undefined;
    };
    const opensTab = (step: Step | undefined): boolean => step?.do === "act" && !step.place && opener(step.act) === "tab";

    /** So many queued lines may go now. One that opens a tab waits for those after it, and so does `app "<the program behind>"` before anything else: with a next line it is not needed. */
    function ready(): number {
      if (complete || closed) return queue.length;
      const tab = queue.findIndex((line, i) => i >= queue.length - TAB_NEEDS && opensTab(stepOf(line)));
      const n = tab < 0 ? queue.length : tab;
      return n === 1 && leading && opens(stepOf(queue[0]!)) ? 0 : n;
    }
    const holds = (): boolean => queue.length > 0 && !ready();

    function finish(): Promise<QuickRound> {
      closed = true;
      if (!abort.signal.aborted) start();
      else if (!running) left.push(...queue.splice(0));
      return (final ??= settle().then(async (round) => {
        await free();
        ended = true;
        return round;
      }));
    }

    return {
      add(written) {
        const lines = written.split("\n").map((l) => l.trim()).filter(Boolean);
        if (closed || !lines.length) return;
        if (why || stuck) return void left.push(...lines);
        queue.push(...lines);
        start();
      },
      rest(over = false) {
        if (final) return final;
        if (!over) return settle();
        complete = true;
        start();
        return settle().then((round) => (nextRound(), round));
      },
      holds,
      async look() {
        const sight = await lookAgain();
        if (sight) window = sight.screen.window ?? UNSEEN;
        return sight;
      },
      end: finish,
      cancel() {
        if (!ended && !abort.signal.aborted) {
          why ??= "cancelled";
          abort.abort();
        }
        return finish();
      },
    };
  }

  return { look, order };
}
