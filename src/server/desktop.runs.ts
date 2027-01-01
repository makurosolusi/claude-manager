import { randomUUID } from "node:crypto";
import { type ActResult, type Agent, type DoneStep, type Reason, type RunView, type Shown, type Snap, type Step, UNSEEN } from "../desktop/desktop.types.ts";
import { SAME_TEXT, unsureText } from "../desktop/desktop.words.ts";
import { restOf } from "./desktop.away.ts";
import { errorText } from "./desktop.deps.ts";
import { behindName, inList, refusal, type Refusal } from "./desktop.say.ts";
import { createStepper, type Filled, type Job, type Mark, RUN_MAX_MS, type StepHost, type Stopped, TEXT_ONCE, type Turn } from "./desktop.step.ts";
import type { Tidy } from "./desktop.tidy.ts";

// Lists of steps (`desktop do`; docs/plans/desktop-fast-t2140.md, section 3): one step after the other, ended by the first that does
// not fit. What is left can go on after the owner's answer. A list never takes the Mac by itself: whatever breaks its turn ends it.

/** A call is answered after this long, also when its list still runs. */
export const ANSWER_MS = 10_000;
/** So long may the command take to ask again. */
const ASK_AGAIN_MS = 3_000;
/** How long the rest of a list, and the answer of one that ended, are kept. */
const KEEP_MS = 600_000;
const UNKNOWN = "This list is no longer running. Run `claude-manager desktop see`.";
const NO_REST = "There is no rest of a list to go on with. Run `claude-manager desktop see` and send the steps that are left.";
const NOT_BEGUN = "Nothing of this list was done: the owner is still asked about the list before it, and `--rest` goes on with that one. Send this list again after it.";
/** After these nothing is kept: the step may have happened, or the owner ended it all. */
const NO_REST_AFTER: ReadonlySet<Reason> = new Set<Reason>(["helper", "stopped", "locked"]);

export interface RunHost extends StepHost {
  tidy: Pick<Tidy, "ran" | "came" | "reuse" | "begin" | "before" | "after" | "end">;
  mark(): Mark;
  inTurn<T>(turn: Turn, work: () => Promise<T>): Promise<T>;
  take(turn: Turn): Promise<{ snap: Snap; same: boolean } | { no: Refusal }>;
  /** Ends the action this turn has on its way, if any. */
  cancel(turn: Turn): void;
  blocked(): Reason | null;
  /** The list stopped because its window is put away: its agent waits for that. */
  putAway(turn: Turn): void;
  /** The refusal with the look behind in it, when the agent's last call was for a program behind that was found. */
  hinted(agentId: string, no: Refusal): Refusal;
}

interface Run {
  id: string;
  job: Job;
  steps: Step[];
  /** Steps of the list as the agent wrote it that were done before this rest of it. */
  before: number;
  /** Its caller looks itself: no last look. */
  look?: false;
  done: RunView["done"];
  /** Fields filled in a row after those, told only when their texts still stand. `once`: the helper owes the second look. */
  fills: { step: FillStep; done: DoneStep; once: boolean }[];
  /** Dropped rests so far when it began; more of them mean that it keeps none. */
  drops: number;
  started: number;
  /** When it ended; null while it runs. */
  over: number | null;
  stop?: RunView["stop"];
  snap?: Snap;
  /** Calls that wait for it, and since when there are none. */
  waiting: number;
  quietSince: number;
  /** The command that waited was ended. */
  left: boolean;
  finished: Promise<void>;
}

type FillStep = Extract<Step, { do: "act" }> & { act: Extract<Extract<Step, { do: "act" }>["act"], { verb: "fill" }> };
const isFill = (s: Step | undefined): s is FillStep => s?.do === "act" && s.act.verb === "fill" && !s.end;

/** What a list begins with; `before` and `look` as in Run, `behind` and `app` as in Turn, the others as in Job. */
type Start = Pick<Run, "steps" | "before" | "look"> & Pick<Turn, "behind" | "app"> & Pick<Job, "shown" | "back" | "snap">;
interface Rest extends Start { agent: string; until: number }

export function createRuns(host: RunHost) {
  const { deps } = host;
  const runs = new Map<string, Run>();
  const sleepers = new Set<() => void>();
  let rest: Rest | null = null;
  let drops = 0;
  /** The job of the newest list, when that one ended without a stop: a list that goes on with its answer works on with a copy. */
  let last: Job | null = null;

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        cancel();
        sleepers.delete(wake);
        resolve();
      };
      const cancel = deps.after(ms, wake);
      sleepers.add(wake);
    });
  }
  const nudge = () => [...sleepers].forEach((wake) => wake());
  const steps = createStepper(host, sleep);

  const kept = (): Rest | null => (rest && deps.now() >= rest.until ? (rest = null) : rest);
  const working = (agentId?: string) => [...runs.values()].find((r) => r.over === null && (agentId === undefined || r.job.turn.agent.id === agentId));

  /** A read text is kept until it has been given out, or nobody is left to give it to. */
  function forgetTexts(run: Run, from = 0) {
    run.done.forEach(({ text, more: _more, again: _again, ...rest }, i) => {
      if (i >= from && text !== undefined) run.done[i] = rest;
    });
  }

  function view(run: Run, after: number): ActResult {
    const { id, stop, snap } = run;
    const done = run.done.slice(after);
    forgetTexts(run, after);
    const left = run.steps.slice(run.done.length).map(({ line, text }) => ({ line, text }));
    const { behind, app } = run.job.turn;
    return { ok: true, run: { ...(behind === undefined ? {} : { behind: behindName(app!) }), id, of: run.before + run.steps.length, done, ms: (run.over ?? deps.now()) - run.started, more: run.over === null, ...(stop ? { stop } : {}), left, ...(snap ? { snap } : {}) } };
  }

  /** Until the list has ended, `by` has come or the caller is gone. */
  async function waitFor(run: Run, by: number, signal?: AbortSignal): Promise<void> {
    if (run.over !== null || signal?.aborted) return;
    let cancel = () => {};
    let onAbort = () => {};
    await Promise.race([
      run.finished,
      new Promise<void>((resolve) => {
        cancel = deps.after(Math.max(0, by - deps.now()), resolve);
        onAbort = resolve;
        signal?.addEventListener("abort", onAbort);
      }),
    ]);
    cancel();
    signal?.removeEventListener("abort", onAbort);
  }

  async function answer(run: Run, after: number, by: number, signal?: AbortSignal): Promise<ActResult> {
    run.waiting++;
    await waitFor(run, by, signal);
    run.waiting--;
    run.quietSince = deps.now();
    if (signal?.aborted && !run.waiting) {
      run.left = true;
      host.cancel(run.job.turn);
      nudge();
    }
    return view(run, after);
  }

  // ---- at work ----

  function begin(agent: Agent, { steps: list, before, shown, look, snap, behind, app, back }: Start, by: number, signal?: AbortSignal, on?: Job): Promise<ActResult> {
    const now = deps.now(), until = now + RUN_MAX_MS, was = host.mark();
    const gone = () => run.left || (run.waiting === 0 && deps.now() - run.quietSince >= ASK_AGAIN_MS);
    // His hand between two lists of one answer counts as within one.
    const job: Job = on ? { ...on, turn: { ...on.turn, was: { ...was, hands: on.turn.was.hands }, gone }, snap, until } : { turn: { agent, was, gone, behind, app }, snap, bound: null, shown, ...(back ? { back } : {}), stirred: false, until };
    last = null;
    const run: Run = { id: randomUUID(), job, steps: list, before, look, done: [], fills: [], drops, started: now, over: null, waiting: 0, quietSince: now, left: false, finished: Promise.resolve() };
    runs.set(run.id, run);
    run.finished = host.inTurn(job.turn, () => work(run, !on));
    return answer(run, 0, by, signal);
  }

  /** Never throws: whatever happens, the caller reads which steps were done. */
  async function work(run: Run, fresh: boolean): Promise<void> {
    run.started = deps.now();
    run.job.until = run.started + RUN_MAX_MS;
    let stop: Stopped | null, left: Rest | undefined;
    try {
      if (fresh) run.job.book = host.tidy.begin(run.job.turn);
      stop = await stepAll(run);
      stop = (await prove(run)) ?? stop; // a field that was cut comes before whatever stopped the list after it
      if (stop) run.stop = { line: run.steps[run.done.length]!.line, ...stop };
      if (stop && isAway(stop)) host.putAway(run.job.turn);
      if (stop && "refused" in stop.why && stop.why.refused === "asking" && !run.done.length && kept()) run.stop!.why = { ...stop.why, message: NOT_BEGUN };
      else if (stop) left = await keepRest(run, stop.why, fresh);
      if (!stop || !noLook(stop)) run.snap = await lastLook(run);
      // Bound to no window, the rest belongs to the one its agent is shown now.
      if (left && run.snap && !run.job.bound) left.shown = run.snap;
    } catch (err) {
      tell(run, []);
      console.error(`desktop: list ${run.id}, step ${run.before + run.done.length + 1} of ${run.before + run.steps.length}: ${errorText(err)}`);
      const next = run.steps[run.done.length];
      if (next) run.stop ??= { line: next.line, why: { ...refusal("helper"), message: "This step failed and may have happened.", began: true } };
    }
    await host.tidy.end(run.job).catch((err) => console.error(`desktop: list ${run.id}: look at what it opened: ${errorText(err)}`));
    const { behind, app } = run.job.turn;
    if (run.stop) run.stop.why = inList(run.stop.why, behind === undefined ? undefined : app);
    else if (run.drops === drops) last = run.job;
    run.over = deps.now();
  }

  async function stepAll(run: Run): Promise<Stopped | null> {
    const { job, steps: list } = run;
    const { turn } = job;
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      // Before a step that may empty or close the form.
      const other = isFill(s) ? null : await prove(run);
      if (other) return other;
      turn.step = { n: run.before + i + 1, of: run.before + list.length };
      const no = steps.ended(job);
      if (no) return { why: no };
      host.touch(turn.agent);
      const later = isFill(list[i + 1]) ? run.fills.filter((f) => f.once).length : undefined;
      await host.tidy.before(job, i === 0);
      const r = await steps.step(job, isFill(s) ? { ...s, act: { ...s.act, later } } : s, list.slice(i + 1));
      await host.tidy.after(job, s, r);
      const cut = "why" in r ? restOf(s, r.why, turn.app ?? "") : null;
      if (cut && cut !== "done") {
        run.steps = run.steps.with(i, cut.step);
        return { why: cut.why };
      }
      if ("why" in r && !cut) return r;
      const read = "text" in r && r.text !== undefined ? { text: r.text, ...(r.more ? { more: r.more, again: r.again } : {}) } : {};
      const done = { line: s.line, ...("note" in r && r.note ? { note: r.note } : {}), ...("proof" in r && r.proof ? { proof: r.proof } : {}), ...read };
      if (isFill(s)) run.fills.push({ step: s, done, once: done.proof === TEXT_ONCE });
      else run.done.push(done);
      for (; job.skip; job.skip--) run.done.push({ line: list[++i]!.line, note: "not needed" });
    }
    return null;
  }

  /** Has the fields filled last looked at once more, all together. The stop when one of them shows another text by now. */
  async function prove(run: Run): Promise<Stopped | null> {
    const owed = run.fills.filter((f) => f.once).length;
    return tell(run, owed ? await steps.filled(run.job, owed) : []);
  }
  /** Tells of these fields; `looks` has the owed ones, and one without a look is not sure. Those that were cut come after the others, as the first steps not done. */
  function tell(run: Run, looks: Filled[]): Stopped | null {
    const { fills } = run, from = run.done.length, next = looks.values();
    const good: Step[] = [], cut: FillStep[] = [];
    run.fills = [];
    for (const { step, done, once } of fills) {
      const look = once ? (next.next().value ?? "sent") : null;
      if (look === "other") {
        cut.push(step);
        continue;
      }
      good.push(step);
      run.done.push(look === null ? done : look === "done" ? { ...done, proof: "text" } : { line: done.line, note: `sent; ${unsureText({ unconfirmed: true })}` });
    }
    if (!cut.length) return null;
    run.steps = [...run.steps.slice(0, from), ...good, ...cut, ...run.steps.slice(from + fills.length)];
    return { why: refusal("not-as-typed", { typed: [...cut[0]!.act.text].length, began: true }) };
  }

  /** The window at work is put away. One that only a step named is not waited for. */
  const isAway = ({ why }: Stopped) => "refused" in why && why.refused === "away" && !why.elsewhere;
  /** A silent helper shows nothing, and neither does a window that is put away. */
  const noLook = (stop: Stopped) => isAway(stop) || ("refused" in stop.why && stop.why.refused === "helper");

  async function keepRest(run: Run, why: Stopped["why"], fresh: boolean): Promise<Rest | undefined> {
    if ("refused" in why && (why.began || NO_REST_AFTER.has(why.refused))) return;
    const { turn, bound } = run.job;
    let shown: Shown | null = bound ?? run.job.shown;
    // The steps before may have opened another window of the same program.
    if (bound && !turn.gone() && ("held" in why || !host.recheck(turn))) {
      const got = await steps.front(turn);
      if ("front" in got && got.front.pid === bound.pid) shown = got.front;
    }
    if (!fresh || run.done.length) shown ??= UNSEEN;
    if (run.drops !== drops) return;
    return rest = { agent: turn.agent.id, steps: run.steps.slice(run.done.length), before: run.before + run.done.length, shown, look: run.look, snap: run.job.snap, behind: turn.behind, app: turn.app, ...(run.job.back?.length ? { back: run.job.back } : {}), until: deps.now() + KEEP_MS };
  }

  /** How the window looks at the end; undefined when it may not be looked at now, or its caller looks itself. */
  async function lastLook({ job, look }: Run): Promise<Snap | undefined> {
    const { turn } = job;
    if (host.recheck(turn) || turn.gone() || typeof turn.behind === "string") return; // a name: that window was never found
    await steps.goBack(job);
    if (look === false) return;
    await steps.settle(job); // when it stays restless, the look is as good as it gets
    if (host.recheck(turn) || turn.gone()) return;
    const got = await host.take(turn);
    if ("no" in got) return;
    const { image: _image, ...snap } = got.snap;
    deps.audit({ verb: "see", decision: "allow", agent: turn.agent, app: snap.app });
    if (!got.same) return snap;
    // A line of its own under the elements, in the place of the whole window; the kept look does not have it, so no step can mean it.
    const zero = { x: 0, y: 0, w: 0, h: 0 };
    return { ...snap, nodes: [...snap.nodes, { ref: (snap.nodes.at(-1)?.ref ?? -1) + 1, role: "AXStaticText", name: SAME_TEXT, frame: snap.view?.frame ?? zero, secure: false }] };
  }

  // ---- calls ----

  function drop(agentId?: string) {
    if (agentId !== undefined && rest?.agent !== agentId && last?.turn.agent.id !== agentId && !working(agentId)) return;
    rest = last = null;
    drops++;
  }

  return {
    /** `shown`, `goesOn`: as in AgentCall. Without the job of the list before it nothing is known of its window, and the agent has to look. */
    start(agent: Agent, { steps: list, shown, snap, behind, look, goesOn }: Pick<Start, "steps" | "shown" | "snap" | "look"> & { behind?: string; goesOn?: true }, by: number, signal?: AbortSignal): Promise<ActResult> | ActResult {
      const on = goesOn && last?.turn.agent.id === agent.id && (last.turn.behind === undefined) === (behind === undefined) ? last : undefined;
      if (goesOn && !on) return refusal("see-first");
      rest = null;
      return begin(agent, { steps: list, before: 0, shown, look, snap, behind, app: behind }, by, signal, on);
    },
    /** This agent has a rest of a list kept. */
    rests: (agentId: string) => kept()?.agent === agentId,
    /** Its rest is kept for as long again. */
    keep(agentId: string) {
      const left = kept();
      if (left?.agent === agentId) left.until = deps.now() + KEEP_MS;
    },
    /** The program this agent's kept rest works in behind; undefined when there is none or it works in front. */
    behind(agentId: string): string | undefined {
      const left = kept();
      return left?.agent === agentId && left.behind !== undefined ? left.app : undefined;
    },
    rest(agent: Agent, by: number, signal?: AbortSignal): Promise<ActResult> | ActResult {
      const left = kept();
      if (left?.agent !== agent.id) return host.hinted(agent.id, { ...refusal("see-first"), message: NO_REST });
      rest = null;
      return begin(agent, left, by, signal);
    },
    more(agent: Agent, id: string, after: number, by: number, signal?: AbortSignal): Promise<ActResult> | ActResult {
      const run = runs.get(id);
      if (run?.job.turn.agent.id === agent.id) return answer(run, after, by, signal);
      const why = host.blocked();
      return why ? refusal(why) : host.hinted(agent.id, { ...refusal("see-first"), message: UNKNOWN });
    },
    /** Waits for the agent's own list; the answer to give when that takes too long. This does not count as waiting for the list. */
    async settled(agent: Agent, by: number, signal?: AbortSignal): Promise<ActResult | null> {
      const run = working(agent.id);
      if (!run) return null;
      await waitFor(run, by, signal);
      return run.over === null ? view(run, run.done.length) : null;
    },
    bind: steps.bind,
    /** Before a look by who drives lists: waits until the window stands still. One that stays restless, or is gone, is the look's to tell. */
    async calm(turn: Turn): Promise<Refusal | null> {
      last = null;
      await steps.settle({ turn, bound: null, shown: null, stirred: true, until: deps.now() + RUN_MAX_MS });
      return host.recheck(turn) ?? (turn.gone() ? refusal("see-first") : null);
    },
    openPlace: steps.openPlace,
    /** A list works, or its rest waits. */
    waits: () => kept() !== null || working() !== undefined,
    /** Ends every sleep, so that a list sees at once what happened. */
    nudge,
    /** The rest is void: of everybody, or only of this agent. */
    drop,
    /** Nobody holds the Mac: his hands are not counted now, so no list goes on with the one before. A rest finds its window by itself. */
    freed: () => void (last = null),
    /** Nothing can be asked for any more. */
    clear() {
      drop();
      runs.clear();
    },
    tick() {
      for (const [id, run] of runs) {
        if (run.over === null && run.job.turn.gone()) host.cancel(run.job.turn); // its command ended between two calls
        else if (run.over !== null && run.job.turn.gone()) forgetTexts(run);
        if (run.over !== null && deps.now() - run.over >= KEEP_MS) runs.delete(id);
      }
    },
  };
}
