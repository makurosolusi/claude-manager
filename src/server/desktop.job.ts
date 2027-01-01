import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { ONESHOT_ENV } from "../claude/claude.oneshot.ts";
import { spawnEnv } from "../claude/connections.spawn.ts";
import { BRAIN_RUN_ENV } from "../claude/run.env.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { failedTwice, firstPrompt, JOB_BROKE, JOB_CLOSED, JOB_ENDED, JOB_NO_SESSION, JOB_NO_STEPS, JOB_RUNS, JOB_SYSTEM, JOB_TOO_LONG, JOB_TOO_MANY, JOB_UNASKED, NO_JOB, nextPrompt, NOT_SEEN, ONLY_LOOKED, onlyLooked, SAY_STEPS, unchecked } from "../desktop/desktop.job.words.ts";
import { lookText } from "../desktop/desktop.look.ts";
import { type ActResult, type Agent, type AgentCall, type Ask, type JobCall, type JobView, type Reason, type Snap, UNSEEN } from "../desktop/desktop.types.ts";
import { machineName } from "../host/manager.label.ts";
import type { QuickWhy } from "../voice/quick.types.ts";
import { QUICK_VERBS } from "../voice/quick.words.ts";
import { SAME_TEXT } from "../desktop/desktop.words.ts";
import { desktop, type DesktopBroker, isSameList } from "./desktop.broker.ts";
import { errorText } from "./desktop.deps.ts";
import { ANSWER_MS } from "./desktop.runs.ts";
import { refusal } from "./desktop.say.ts";
import { endsOrder } from "./quick.lines.ts";
import { createQuickSession, type QuickSession } from "./quick.session.ts";
import { createQuickSteps, type QuickOrder, type QuickRound } from "./quick.steps.ts";

// A whole job on the Mac (`desktop job`, T-2740): the agent says what must be reached, one Claude session that stays open answers with
// steps, and each runs once its line is written, as that agent's own, so the lock, the questions, Stop and `release` treat them like its `desktop do`. A job goes on
// without its command and keeps its result for a while. Goals, steps, answers and the window are never logged.

const JOB_MAX_MS = 10 * 60_000, KEEP_MS = 10 * 60_000, IDLE_MS = 5 * 60_000;
const ANSWERS_MAX = 20;
/** An agent that is told "not done yet" asks again within seconds. When nobody does, its chat is gone, and nothing more may be clicked for it. */
const UNASKED_MS = 60_000;
/** Keeps the child of a long job small; every message holds all that its job needs, so a new one can go on in the middle. */
const TURNS_PER_CHILD = 12;
/** The first answer may have to wait for the child's start. */
const LIMITS = { firstTextMs: 15_000, pictureMs: 20_000, turnMs: 40_000 };
/** How often a question or a Stop is looked for. */
const WATCH_MS = 500;
/** How long, and how often, a look is tried again while the owner has the mouse or another agent the Mac. */
const LOOK_WAIT_MS = 120_000, LOOK_POLL_MS = 2_000;
const LOOK_AGAIN: ReadonlySet<Reason> = new Set(["busy", "paused", "asking", "locked", "away"]);
/** `desktop do` would be refused for these too, so no session is asked. After any other the job can begin with a program of its own. */
const NO_BEGIN: ReadonlySet<Reason> = new Set(["off", "unsupported", "permission", "locked", "busy", "paused", "asking", "stopped"]);
/** What an agent may still do itself while its job works: the rest would come between its steps, or take the owner's No away from it. */
const BESIDE: ReadonlySet<AgentCall["do"]> = new Set(["release", "yes", "picture", "more"]);

type NotDone = Exclude<ActResult, { ok: true }>;
type End = NonNullable<JobView["end"]>;

export interface JobDeps {
  broker: Pick<DesktopBroker, "agent" | "view">;
  session: Pick<QuickSession, "start" | "ask" | "interrupt" | "stop">;
  mac(): string;
  now(): number;
  after(ms: number, fn: () => void): () => void;
  /** Told of every answer of the broker, as for the agent's own calls. */
  note(call: AgentCall, result: ActResult, came: number): void;
}

interface Job extends Pick<JobView, "id" | "did" | "unsure" | "left" | "snap" | "end"> {
  agent: Agent;
  goal: string;
  behind?: string;
  started: number;
  over: number | null;
  /** Why it has to end now, whatever its session says. */
  halted: End | null;
  order: QuickOrder | null;
  /** Its question is being taken back: what was closed with it. */
  freed: Promise<string[]> | null;
  /** The broker's answer to the last look, and its last refusal. */
  saw: ActResult | null;
  no: NotDone | null;
  /** The question its agent was told of. */
  told?: string;
  /** Calls that wait for it now; and while there is none, the end of the count that waits for one. */
  waiting: number;
  stopCount(): void;
  finished: Promise<void>;
  finish(): void;
}

export interface DesktopJobs {
  call(c: JobCall, signal?: AbortSignal): Promise<ActResult>;
  /** The refusal for a call of an agent whose job is at work, or null. A `release` ends the job first. */
  before(c: AgentCall, signal?: AbortSignal): Promise<ActResult | null>;
  /** For the dashboard's end. */
  end(): Promise<void>;
}

const END_LINE = /^(DONE|FAIL)\b[:.\s-]*(.*)$/;
const isVerb = (line: string) => QUICK_VERBS.has(line.split(/\s/, 1)[0]!);

/** Reads an answer while it is written; `give` gets each line to run once, when it is complete. Words without a step behind them are dropped; all after the end is the result, also what reads like a step: it may quote the window. */
function answerReader(give: (line: string) => void) {
  let open = "", end: { done: boolean; said: string[] } | null = null;
  /** The words before the first step; null once it came. */
  let held: string[] | null = [];
  function take(raw: string): void {
    const line = raw.trim();
    if (!line || line.startsWith("```")) return;
    if (end) return void end.said.push(line);
    const [, word, first] = END_LINE.exec(line) ?? [];
    if (word) return void (end = { done: word === "DONE", said: first ? [first] : [] });
    if (held && !isVerb(line)) return void held.push(line);
    const lines = [...(held ?? []), line];
    held = null;
    lines.forEach((l) => give(l));
  }
  return {
    push(chunk: string): void {
      const lines = (open + chunk).split("\n");
      open = lines.pop()!;
      lines.forEach(take);
    },
    /** The answer ended well: its last line counts too. */
    end(): End | null {
      take(open);
      return end && { done: end.done, text: end.said.join("\n") || (end.done ? "The job is done." : "The job cannot be done.") };
    },
  };
}

/** The steps of a whole answer, and its end. */
export function readAnswer(text: string): { steps: string[]; end: End | null } {
  const steps: string[] = [];
  const reader = answerReader((line) => void steps.push(line));
  reader.push(text);
  return { steps, end: reader.end() };
}

export function createDesktopJobs(d: JobDeps): DesktopJobs {
  /** The newest job of each agent, by its id. */
  const jobs = new Map<string, Job>();
  let current: Job | null = null;
  let stopIdle = () => {};
  let closing = false;

  const sleep = (ms: number) => new Promise<void>((resolve) => void d.after(ms, resolve));
  const halted = (job: Job): End | null => job.halted;
  const notDone = (text: string, why?: Reason): End => ({ done: false, text, ...(why ? { why } : {}) });

  /** `releases`: a release follows, which takes the question back itself. */
  function halt(job: Job, end: End, releases = false): void {
    if (job.over !== null || job.halted) return;
    job.halted = end;
    d.session.interrupt();
    if (job.order && question(job) && !releases) job.freed = takeBack(job);
    void job.order?.cancel();
  }

  /** The owner's Yes would do nothing any more. Only a release drops a question, and it closes what the agent opened. */
  async function takeBack(job: Job): Promise<string[]> {
    try {
      const r = await brokerOf(job).agent({ agent: job.agent, do: "release" });
      return (r.ok && r.tidied) || [];
    } catch (err) {
      console.error(`desktop: take back the question of job ${job.id}: ${errorText(err)}`);
      return [];
    }
  }

  /** The one place where a job ends. */
  function close(job: Job, end: End): void {
    Object.assign(job, { end, over: d.now(), order: null });
    current = null;
    job.stopCount();
    d.after(KEEP_MS, () => void (jobs.get(job.agent.id) === job && jobs.delete(job.agent.id)));
    job.finish();
  }

  const stopSession = () => void d.session.stop().catch((err) => console.error(`desktop: stop the session of the jobs: ${errorText(err)}`));

  // ---- what the agent reads ----

  function question(job: Job): Ask | null {
    const { ask } = d.broker.view();
    if (!ask || ask.agent.id !== job.agent.id || job.over !== null) return null;
    const { crop: _crop, detail: _detail, ...shown } = ask;
    return shown;
  }

  /** Ends a job that no call has waited for in UNASKED_MS. Time in which the owner is asked does not count. */
  function count(job: Job): void {
    let left = UNASKED_MS;
    const tick = () => {
      if (!question(job)) left -= WATCH_MS;
      if (left < 0) halt(job, notDone(JOB_UNASKED));
      else job.stopCount = d.after(WATCH_MS, tick);
    };
    job.stopCount = d.after(WATCH_MS, tick);
  }

  async function answer(job: Job, came: number, signal?: AbortSignal, untilEnd = false): Promise<ActResult> {
    job.waiting++;
    job.stopCount();
    try {
      return await held(job, came, signal, untilEnd);
    } finally {
      if (--job.waiting === 0 && job.over === null) count(job);
    }
  }

  /** Until it is over, a question is new, or ANSWER_MS have passed. */
  async function held(job: Job, came: number, signal?: AbortSignal, untilEnd = false): Promise<ActResult> {
    for (;;) {
      const held = question(job), news = held !== null && held.id !== job.told;
      if (job.over !== null || (news && !untilEnd) || signal?.aborted || d.now() - came >= ANSWER_MS) {
        if (held && !signal?.aborted) job.told = held.id;
        const { id, did, unsure, left, end, snap } = job;
        const more = job.over === null;
        return { ok: true, job: { id, more, ms: (job.over ?? d.now()) - job.started, did: [...did], unsure: [...unsure], left: [...left], ...(held ? { held } : {}), ...(news ? { news } : {}), ...(more ? {} : { end, ...(snap ? { snap } : {}) }) } };
      }
      await Promise.race([job.finished, sleep(WATCH_MS)]);
    }
  }

  // ---- at work ----

  /** The broker, with what this job must know of its answers. */
  const brokerOf = (job: Job): JobDeps["broker"] => ({
    view: d.broker.view,
    async agent(call, signal) {
      const came = d.now();
      if (call.do === "run" || call.do === "rest") job.snap = undefined; // its steps change what the last look showed
      const r = await d.broker.agent(call, signal);
      d.note(call, r, came);
      if (call.do === "see") job.saw = r;
      if (!r.ok) job.no = r;
      else {
        job.no = r.run?.stop?.why ?? job.no;
        job.snap = r.snap ?? r.run?.snap ?? job.snap;
      }
      return r;
    },
  });

  const reasonOf = (no: NotDone): Reason => ("held" in no ? "asking" : no.refused);
  /** The end of a job that the Mac refused, in the broker's own words when they are known. */
  function refused(job: Job, why: QuickWhy, who?: string | null): End {
    const reason: Reason = why === "cancelled" || why === "bad-line" ? "helper" : why;
    const { no } = job;
    return notDone(no && "message" in no && no.refused === reason ? no.message : refusal(reason, who ? { name: who } : {}).message, reason);
  }

  /** One answer; `give` gets its steps while it is written. broke: the session failed, so the last line and the end do not count. A Stop of the owner does not wait for it. */
  async function ask(job: Job, prompt: string, picture: string | undefined, give: (line: string) => void): Promise<{ broke: boolean; end: End | null }> {
    const reader = answerReader(give);
    let stopWatch = () => {};
    const watch = () => {
      if (d.broker.view().state === "stopped") d.session.interrupt();
      else stopWatch = d.after(WATCH_MS, watch);
    };
    watch();
    // One that throws has failed too: steps may be under way, and they are to be waited for and told.
    const how = await d.session.ask(prompt, reader.push, picture).catch((err) => (console.error(`desktop: the session of job ${job.id}: ${errorText(err)}`), "failed"));
    stopWatch();
    return how === "done" ? { broke: false, end: reader.end() } : { broke: true, end: null };
  }

  /** The window after a list; not `seen`: there is none that can be read. An end: it cannot be looked at any more. */
  async function look(job: Job, order: QuickOrder): Promise<{ text: string; picture?: string; seen: boolean; snap?: Snap } | { end: End }> {
    for (let waited = 0; ; waited += LOOK_POLL_MS) {
      job.saw = null;
      const sight = await order.look();
      if (job.halted) return { end: job.halted };
      const saw = job.saw as ActResult | null;
      const why = saw && !saw.ok ? reasonOf(saw) : "helper", seen = !!saw?.ok && !!saw.snap;
      if (sight && (seen || (sight.blind && !LOOK_AGAIN.has(why)))) return { text: sight.screen.text, ...(sight.picture ? { picture: sight.picture } : {}), seen, ...(saw?.ok && saw.snap ? { snap: saw.snap } : {}) };
      if (!LOOK_AGAIN.has(why) || waited >= LOOK_WAIT_MS) return { end: refused(job, why) };
      await sleep(LOOK_POLL_MS);
      if (job.halted) return { end: job.halted };
    }
  }

  function keep(job: Job, round: QuickRound, because: string | undefined): void {
    job.did.push(...round.did);
    job.unsure.push(...round.unsure);
    const at = round.left.indexOf(round.failed ?? "");
    job.left = round.left.map((text, i) => ({ text, ...(i === at && because ? { why: because } : {}) }));
  }

  async function work(job: Job, first: Snap | null): Promise<End> {
    const { goal, behind } = job;
    const order = createQuickSteps({ broker: brokerOf(job), mac: d.mac, after: d.after, agent: job.agent, waitMs: JOB_MAX_MS, ownLook: true }).order({ behind, window: first ? { bundleId: first.bundleId, windowId: first.windowId } : UNSEEN });
    job.order = order;
    /** Each step that failed, with its reason. */
    const failures = new Set<string>();
    let window = first && lookText(first, null);
    let picture: string | undefined;
    let prompt = firstPrompt(goal, window, behind);
    let seen = window !== null;
    /** The window the session was shown last. */
    let shown = first;
    /** In a row: no answer, one without step and end, a DONE without a window. */
    let silent = 0, empty = 0, unseen = 0;
    /** A DONE after nothing but looking is asked about once. */
    let doubted = false;
    for (let n = 0; n < ANSWERS_MAX; n++) {
      let gave = false as boolean;
      const { broke, end } = await ask(job, prompt, picture, (line) => {
        gave = true;
        order.add(line);
      });
      // Whatever became of the answer: the steps it began are waited for, and told.
      const round = gave ? await order.rest(true) : null;
      let because = round?.because, note: string | undefined;
      const over = halted(job) ?? (d.broker.view().state === "stopped" ? refused(job, "stopped") : null) ?? (round?.why && endsOrder(round.why) ? refused(job, round.why, round.who) : null);
      if (round) keep(job, round, because ?? over?.text);
      if (over) return over;
      if (!broke) silent = 0;
      else if (++silent > 1) return notDone(JOB_NO_SESSION);
      else if (!round) continue;
      if (round) {
        empty = unseen = 0;
        if (round.why) {
          const failed = round.failed ?? round.left[0] ?? "", key = `${round.why} ${failed}`;
          if (failures.has(key)) return notDone(failedTwice(failed, because ?? refusal(round.why as Reason).message));
          failures.add(key);
          because ??= round.why === "bad-line" ? undefined : refusal(round.why as Reason).message;
        }
      } else if (end) {
        if (!end.done) return { ...end, said: true };
        if (!seen) {
          if (++unseen > 1) return notDone(unchecked(end.text));
          note = NOT_SEEN;
        } else if (!doubted && onlyLooked([...job.did, ...job.unsure])) {
          doubted = true;
          note = ONLY_LOOKED;
        } else return { ...end, said: true };
      } else if (++empty > 1) return notDone(JOB_NO_STEPS);
      else note = SAY_STEPS;
      if (round || end) {
        const sight = await look(job, order);
        if ("end" in sight) return sight.end;
        ({ text: window, picture, seen } = sight);
        const sent = round && (round.did.length || round.unsure.length || round.begun);
        if (sent && shown && sight.snap && isSameList(shown, sight.snap)) note = SAME_TEXT;
        shown = sight.snap ?? null;
      }
      const { did, unsure } = job;
      prompt = nextPrompt(goal, { did, unsure, failed: round?.failed ?? null, why: because, begun: round?.begun, left: round?.left ?? [] }, window, note, behind);
    }
    return notDone(JOB_TOO_MANY);
  }

  async function run(job: Job, first: Snap | null): Promise<void> {
    const stopClock = d.after(JOB_MAX_MS, () => halt(job, notDone(JOB_TOO_LONG)));
    let end: End;
    try {
      d.session.start();
      end = await work(job, first);
    } catch (err) {
      console.error(`desktop: job ${job.id}: ${errorText(err)}`);
      end = notDone(JOB_BROKE, "helper");
    }
    stopClock();
    const tidied = (await job.freed) ?? [];
    end = job.halted ?? end;
    close(job, { ...end, text: [end.text, ...tidied].join("\n") });
    // The window of this job is nothing for the next one, which may be another agent's: that one finds a new child waiting.
    stopSession();
    if (closing) return;
    d.session.start();
    stopIdle = d.after(IDLE_MS, stopSession);
  }

  const runs = (): ActResult => ({ ...refusal("busy"), message: JOB_RUNS });

  async function start({ agent, goal, behind }: Extract<JobCall, { do: "job" }>, signal?: AbortSignal): Promise<ActResult> {
    if (closing) return { ...refusal("helper"), message: JOB_CLOSED };
    if (current) return current.agent.id === agent.id ? runs() : refusal("busy", { name: current.agent.name, n: 1 });
    const came = d.now();
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const job: Job = { id: randomUUID(), agent, goal: goal.trim(), behind, started: came, over: null, did: [], unsure: [], left: [], halted: null, order: null, freed: null, saw: null, no: null, waiting: 0, stopCount: () => {}, finished, finish };
    current = job; // before the first wait: two calls at once must not both begin
    let first: ActResult;
    try {
      first = await brokerOf(job).agent({ agent, do: "see", image: false, ...(behind === undefined ? {} : { behind }) });
    } catch (err) {
      close(job, halted(job) ?? notDone(JOB_BROKE, "helper"));
      throw err;
    }
    const stopped = halted(job);
    if (!stopped && !first.ok && NO_BEGIN.has(reasonOf(first))) {
      close(job, refused(job, reasonOf(first))); // for a `--more` or `--stop` that waits for it; an earlier result stays
      return first;
    }
    jobs.set(agent.id, job);
    if (stopped) close(job, stopped); // while the window was looked at: nothing was asked and nothing is sent
    else {
      stopIdle();
      void run(job, first.ok ? (first.snap ?? null) : null);
    }
    return answer(job, came, signal);
  }

  /** The one at work first: until its first look is over it is not among `jobs`. */
  const own = (agent: Agent, id?: string): Job | undefined =>
    [current, jobs.get(agent.id)].find((job) => job?.agent.id === agent.id && (id === undefined || job.id === id)) ?? undefined;

  return {
    async call(c, signal) {
      if (c.do === "job") return start(c, signal);
      const came = d.now(), job = own(c.agent, c.job);
      if (!job) return { ...refusal("see-first"), message: NO_JOB };
      if (c.do === "job-stop") halt(job, notDone(JOB_ENDED));
      return answer(job, came, signal, c.do === "job-stop");
    },
    async before(c, signal) {
      const job = current;
      if (job?.agent.id !== c.agent.id) return null;
      if (!BESIDE.has(c.do)) return runs();
      if (c.do !== "release") return null;
      halt(job, notDone(JOB_ENDED), true);
      await answer(job, d.now(), signal, true);
      return null;
    },
    async end() {
      closing = true;
      if (current) halt(current, notDone(JOB_CLOSED));
      stopIdle();
      await d.session.stop();
    },
  };
}

/** Claude Code then attaches no file that the job or the window happens to name (quick.api.ts does the same). */
const NO_ATTACHMENTS_ENV = "CLAUDE_CODE_DISABLE_ATTACHMENTS";
function childEnv(): Record<string, string> {
  const set = Object.entries(spawnEnv(process.env)).filter((e): e is [string, string] => e[1] !== undefined);
  return { ...Object.fromEntries(set), [ONESHOT_ENV]: "1", [BRAIN_RUN_ENV]: "1", [NO_ATTACHMENTS_ENV]: "1" };
}

/** The jobs of this dashboard; its session starts with the first one. */
export function realJobs(note: JobDeps["note"]): DesktopJobs {
  let folder: string | null = null;
  const session = createQuickSession({
    claudeBin: () => resolveClaudeBin().path,
    model: () => loadConfigSync().tiers.work,
    system: JOB_SYSTEM,
    cwd: () => (folder ??= mkdtempSync(join(tmpdir(), "cm-job-"))), // no project CLAUDE.md, hooks or .mcp.json load from here
    env: childEnv,
    log: (line) => console.error(line),
    purpose: "desktop_job",
    turnsPerChild: TURNS_PER_CHILD,
    limits: LIMITS,
    name: "desktop job",
  });
  return createDesktopJobs({
    broker: desktop, session, note,
    mac: () => machineName(),
    now: Date.now,
    after(ms, fn) {
      const timer = setTimeout(fn, ms);
      timer.unref(); // a result that is kept does not hold up the dashboard's end
      return () => clearTimeout(timer);
    },
  });
}
