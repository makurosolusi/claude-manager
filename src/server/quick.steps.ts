import { withNeeds } from "../desktop/desktop.controls.ts";
import { lookText } from "../desktop/desktop.look.ts";
import { parseSteps } from "../desktop/desktop.steps.ts";
import type { ActResult, Agent, AgentCall, Reason, Snap, Step } from "../desktop/desktop.types.ts";
import type { QuickWhy } from "../voice/quick.types.ts";
import { QUICK_STEPS, type QuickScreen } from "../voice/quick.words.ts";
import type { DesktopBroker } from "./desktop.broker.ts";
import { errorText } from "./desktop.deps.ts";

// Step lines of a spoken order, run through the desktop broker as they arrive: the first at once, later ones gathered into one
// list. The broker decides everything about the Mac; this only sends, waits and tells what was done.

/** Step texts. unsure: sent, or begun, with nothing to show it worked. failed: the one that stopped the order, begun or not; or null. */
export interface QuickRound { did: string[]; unsure: string[]; left: string[]; failed: string | null; why: QuickWhy | null; who: string | null; screen: QuickScreen | null }
export interface QuickOrder {
  add(line: string): void;
  rest(): Promise<QuickRound>;
  end(): Promise<QuickRound>;
  cancel(): Promise<QuickRound>;
}
export interface QuickStepsDeps {
  broker: Pick<DesktopBroker, "agent" | "view">;
  mac(): string;
  after(ms: number, fn: () => void): () => void;
}

const AGENT: Agent = { id: "quick-voice", name: "Voice" };
const POLL_MS = 2_000, AWAY_POLL_MS = 1_000, WAIT_MAX_MS = 120_000;
/** How long a cancelled call may still take to answer with what it did. */
const GRACE_MS = 500;
const WAITABLE: ReadonlySet<Reason> = new Set(["busy", "paused", "asking", "locked", "away"]);
const VERBS = new Set<string>(QUICK_STEPS);

type NotDone = Exclude<ActResult, { ok: true }>;
const reasonOf = (no: NotDone): Reason => ("held" in no ? "asking" : no.refused);
/** A window that only a step named does not come back by waiting. */
const waitable = (no: NotDone) => "held" in no || (WAITABLE.has(no.refused) && !no.elsewhere);

export function createQuickSteps(d: QuickStepsDeps): { look(): Promise<QuickScreen | null>; order(): QuickOrder } {
  /** Orders that may hold the Mac: a look must not release it under them. All use one agent. */
  let holding = 0;

  const screenOf = (snap: Snap): QuickScreen => ({ mac: d.mac(), text: lookText(snap, null) });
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

  async function look(): Promise<QuickScreen | null> {
    let asked = false;
    try {
      const { state, grants, user } = d.broker.view();
      // Before the helper's first answer the view says needs-grant with no grant: the broker finds out, and refuses if so.
      if (user || !(state === "ready" || (state === "needs-grant" && !grants.ax && !grants.screen))) return null;
      asked = true;
      const got = await d.broker.agent({ agent: AGENT, do: "see", image: false });
      return got.ok && got.snap ? screenOf(got.snap) : null;
    } catch (err) {
      console.error(`quick steps: look: ${errorText(err)}`);
      return null;
    } finally {
      if (asked && !holding) await release();
    }
  }

  function order(): QuickOrder {
    const abort = new AbortController();
    const queue: string[] = [];
    let did: string[] = [], unsure: string[] = [], left: string[] = [];
    let why: QuickWhy | null = null, who: string | null = null, screen: QuickScreen | null = null;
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

    /** One list to its end. `todo` loses what was done; what stays is left. Null: all of it went. */
    async function drive(steps: Step[], todo: Map<number, string>): Promise<QuickWhy | null> {
      let next: AgentCall = { agent: AGENT, do: "run", steps: withNeeds(steps) };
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
          screen = run.snap ? screenOf(run.snap) : null;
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
        if (!started || !waitable(no)) return reasonOf(no);
        for (;;) {
          const ms = "refused" in no && no.refused === "away" ? AWAY_POLL_MS : POLL_MS;
          if (waited >= WAIT_MAX_MS) return reasonOf(no);
          await sleep(ms);
          waited += ms;
          if (abort.signal.aborted) return "cancelled";
          const w = await call({ agent: AGENT, do: "wait" });
          if (!w || abort.signal.aborted) return "cancelled";
          if (w.ok) break;
          if (!waitable(w)) return reasonOf(w);
          no = w;
        }
        waitedFor = reasonOf(no);
        next = { agent: AGENT, do: "rest" };
        got = 0;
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
            stop = await drive(parsed.steps, todo);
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
        const round = { did, unsure, left, failed, why, who, screen };
        did = [];
        unsure = [];
        left = [];
        failed = null;
        return round;
      }));
    }

    function finish(): Promise<QuickRound> {
      closed = true;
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
        if (running) return;
        running = true;
        idle = pump();
      },
      rest: () => final ?? settle(),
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
