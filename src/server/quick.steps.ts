import { withNeeds } from "../desktop/desktop.controls.ts";
import { badSteps, BROWSER_IDS } from "../desktop/desktop.gate.ts";
import { lookText } from "../desktop/desktop.look.ts";
import { parseSteps } from "../desktop/desktop.steps.ts";
import type { ActResult, Agent, AgentCall, Reason, Snap, Step } from "../desktop/desktop.types.ts";
import type { QuickWhy } from "../voice/quick.types.ts";
import { QUICK_STEPS, type QuickScreen } from "../voice/quick.words.ts";
import { plainName } from "./desktop.apps.ts";
import { ended as notRunning } from "./desktop.away.ts";
import type { DesktopBroker } from "./desktop.broker.ts";
import { errorText } from "./desktop.deps.ts";

// Step lines of a quick order, run through the desktop broker as they arrive: the first at once, later ones gathered into one
// list. The broker decides everything about the Mac; this only sends, waits and tells what was done.

/** `behind`: seen in a program that need not be in front. */
export interface SeenScreen extends QuickScreen { app?: string; behind?: true; browser?: true }
/** Step texts. unsure: sent, or begun, with nothing to show it worked. failed: the one that stopped the order, begun or not; or null.
 *  app: the program of the last steps, when known. gone: the program to work in behind is not running. */
export interface QuickRound { did: string[]; unsure: string[]; left: string[]; failed: string | null; why: QuickWhy | null; who: string | null; screen: SeenScreen | null; app?: string; gone?: string }
/** `behind`: the program a typed order works in while the page he types in stays in front. */
export interface QuickOrderHow { typed?: true; behind?: string }
export interface QuickOrder {
  add(line: string): void;
  /** `over`: no line of this round follows, so one that is held goes now. */
  rest(over?: boolean): Promise<QuickRound>;
  /** The line added last waits for the next one. */
  holds(): boolean;
  /** The program the next look belongs to; undefined: what is in front. */
  behind(): string | undefined;
  end(): Promise<QuickRound>;
  cancel(): Promise<QuickRound>;
}
export interface QuickStepsDeps {
  broker: Pick<DesktopBroker, "agent" | "view">;
  mac(): string;
  after(ms: number, fn: () => void): () => void;
}

export const QUICK_AGENT: Agent = { id: "quick-voice", name: "Voice" };
const AGENT = QUICK_AGENT;
const POLL_MS = 2_000, AWAY_POLL_MS = 1_000, WAIT_MAX_MS = 120_000;
/** He just typed the order: his hand may still move when its first step comes. */
const HAND_MAX_MS = 15_000;
/** Refused behind for one of these, a list does not go in front instead. */
const NOT_IN_FRONT: ReadonlySet<Reason> = new Set(["off", "unsupported", "permission", "busy", "locked", "stopped", "denied", "never", "secure", "paused", "asking"]);
/** How long a cancelled call may still take to answer with what it did. */
const GRACE_MS = 500;
const WAITABLE: ReadonlySet<Reason> = new Set(["busy", "paused", "asking", "locked", "away"]);
const VERBS = new Set<string>(QUICK_STEPS);

type NotDone = Exclude<ActResult, { ok: true }>;
const reasonOf = (no: NotDone): Reason => ("held" in no ? "asking" : no.refused);
/** A window that only a step named does not come back by waiting. */
const waitable = (no: NotDone) => "held" in no || (WAITABLE.has(no.refused) && !no.elsewhere);

/** `look`: null when nothing can be seen, "gone" when `behind` is not running. */
export function createQuickSteps(d: QuickStepsDeps): { look(behind?: string): Promise<SeenScreen | "gone" | null>; order(how?: QuickOrderHow): QuickOrder } {
  /** Orders that may hold the Mac: a look must not release it under them. All use one agent. */
  let holding = 0;

  const screenOf = (snap: Snap, behind?: string): SeenScreen => ({
    mac: d.mac(), text: lookText(snap, null), app: behind ?? snap.app,
    ...(behind === undefined ? {} : { behind: true }), ...(BROWSER_IDS.has(snap.bundleId?.toLowerCase()) ? { browser: true } : {}),
  });
  const otherUser = (): string | null => {
    const user = d.broker.view().user;
    return user && user.id !== AGENT.id ? user.name : null;
  };
  async function release(): Promise<void> {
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
    /** No line of this round was taken yet. */
    let leading = true;
    let app: string | undefined, gone: string | undefined;
    /** A step of this order may have happened. */
    let moved = false;
    let did: string[] = [], unsure: string[] = [], left: string[] = [];
    let why: QuickWhy | null = null, who: string | null = null, screen: SeenScreen | null = null;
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
      const answer = d.broker.agent(c, abort.signal);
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
    async function drive(steps: Step[], todo: Map<number, string>, inside?: string): Promise<QuickWhy | "front" | null> {
      let next: AgentCall = { agent: AGENT, do: "run", steps: withNeeds(steps), ...(inside === undefined ? {} : { behind: inside }) };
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
            (note?.startsWith("sent") ? unsure : did).push(text);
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
            return run.stop.why.refused;
          }
          if (abort.signal.aborted) return "cancelled";
          if (!run.stop) return null;
          no = run.stop.why;
        } else {
          if (abort.signal.aborted) return "cancelled";
          // A locked screen drops the broker's rest: what stopped the list says more than "see first".
          if (waitedFor && "refused" in r && r.refused === "see-first") return waitedFor;
          no = r;
        }
        const reason = reasonOf(no);
        if (inside !== undefined && todo.size === all && "refused" in no && !no.began && !NOT_IN_FRONT.has(reason)) {
          if (notRunning(no)) gone = inside;
          return "front";
        }
        const hand = how.typed && reason === "paused" && !moved;
        if (!waitable(no) || (!started && !hand)) return reason;
        const most = hand ? HAND_MAX_MS : WAIT_MAX_MS;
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
        if (hand && !r.ok && next.do === "run") continue; // the list was never taken, so there is no rest of it: it is sent again
        waitedFor = reasonOf(no);
        next = { agent: AGENT, do: "rest" };
      }
    }

    function fail(reason: QuickWhy): void {
      why ??= reason;
      if (reason === "busy") who = otherUser();
    }

    /** Why nothing may be sent at all. The rest the broker refuses itself. */
    function closedMac(): QuickWhy | null {
      const { state } = d.broker.view();
      if (state === "off" || state === "unsupported" || state === "locked" || state === "stopped") return state;
      return otherUser() === null ? null : "busy";
    }

    const opens = (step: Step | undefined): boolean => behind !== undefined && step?.do === "app" && plainName(step.name) === plainName(behind);

    /** One list where it belongs: behind when it can, else in front. Afterwards `todo` holds what is left. */
    async function runList(steps: Step[], todo: Map<number, string>): Promise<QuickWhy | null> {
      const inside = behind;
      if (inside === undefined) return (await drive(steps, todo)) as QuickWhy | null;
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
        while (queue.length && !why) {
          if (!used) {
            const no = closedMac();
            if (no) {
              fail(no);
              break;
            }
            used = true;
            holding++;
          }
          const lines = queue.splice(0);
          const parsed = lines.every((line) => VERBS.has(line.split(/\s/, 1)[0]!)) ? parseSteps(lines.join("\n"), { readSvg: () => "" }) : null;
          if (!parsed?.ok) {
            left.push(...lines);
            fail("bad-line");
            break;
          }
          const todo = new Map(parsed.steps.map((s) => [s.line, s.text]));
          let stop: QuickWhy | null;
          at = null;
          try {
            stop = await runList(parsed.steps, todo);
          } catch (err) {
            console.error(`quick steps: run a list of ${parsed.steps.length}: ${errorText(err)}`);
            stop = "helper";
          }
          if (stop) {
            fail(stop);
            if (stop !== "cancelled") failed = at;
            left.push(...todo.values());
          }
        }
      } catch (err) {
        console.error(`quick steps: order: ${errorText(err)}`);
        fail("helper");
      } finally {
        running = false; // before any await: a line added now starts its own pump
        if (why) {
          left.push(...queue.splice(0));
          await free();
        }
      }
    }

    /** All who wait at the same time get the same round. */
    function settle(): Promise<QuickRound> {
      return (settling ??= idle.then(() => {
        settling = null;
        const round = { did, unsure, left, failed, why, who, screen, app, gone };
        gone = undefined;
        did = [];
        unsure = [];
        left = [];
        failed = null;
        return round;
      }));
    }

    function start(): void {
      if (running || !queue.length) return;
      running = true;
      leading = false;
      idle = pump();
    }

    /** `app "<that program>"` before anything else: with a next line it is not needed, so it waits for one. */
    function holds(): boolean {
      if (!leading || running || behind === undefined || queue.length !== 1) return false;
      const one = parseSteps(queue[0]!, { readSvg: () => "" });
      return one.ok && opens(one.steps[0]);
    }

    function finish(): Promise<QuickRound> {
      closed = true;
      if (!abort.signal.aborted) start();
      return (final ??= settle().then(async (round) => {
        await free();
        ended = true;
        return round;
      }));
    }

    return {
      add(written) {
        const lines = written.split("\n").map((l) => l.trim()).filter(Boolean);
        if (closed || why || !lines.length) return;
        queue.push(...lines);
        if (!holds()) start();
      },
      rest(over = false) {
        if (final) return final;
        if (!over) return settle();
        start();
        return settle().then((round) => ((leading = true), round));
      },
      holds,
      behind: () => behind,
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
