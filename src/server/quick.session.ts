/**
 * One `claude -p` child that is already running and waits, so an answer to spoken words starts without the start-up time
 * of a new process (T-2373). It takes one question at a time, and a question never waits long for an answer: every
 * failure is "failed", which the caller treats as "leave it to the manager", and the next question starts a new child.
 */
import { isolationArgs, logAiCall, sealPrompt, whyOf, type AiPurpose, type AiWhy } from "../claude/claude.oneshot.ts";
import { ChatProcess } from "../host/chat.process.ts";
import type { UiEvent } from "../host/chat.events.ts";

/** Later than this, the spoken answer is no quicker than the usual way. */
const FIRST_TEXT_MS = 2_500;
/** A picture takes the model longer to read, and by then his first steps have been done. */
const FIRST_TEXT_PICTURE_MS = 6_000;
const TURN_MS = 10_000;
/** The child keeps every turn in its context, which makes each next one slower and dearer. */
const TURNS_PER_CHILD = 20;
/** This many exits without one good turn means a start will not help for a while. */
const EXITS_BEFORE_PAUSE = 3;
const PAUSE_MS = 60_000;

export type QuickOutcome = "done" | "dropped" | "failed";
export type QuickChild = Pick<ChatProcess, "send" | "interrupt" | "stop" | "onEvent" | "onExit">;

export interface QuickSessionDeps {
  claudeBin(): string;
  model(): string;
  system: string;
  /** An empty private folder. */
  cwd(): string;
  env(): Record<string, string>;
  spawn?: (cmd: string[], opts: { cwd: string; env: Record<string, string> }) => QuickChild;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  record?: typeof logAiCall;
  log(text: string): void;
  /** What the work log calls each turn. */
  purpose?: AiPurpose;
  /** A child is replaced after this many turns. */
  turnsPerChild?: number;
  /** How long a question waits for its first text (without and with a picture), and a turn for its end. */
  limits?: { firstTextMs: number; pictureMs: number; turnMs: number };
  /** Begins each log line. */
  name?: string;
}

/** One picture or a list of them, each a JPEG in base64. */
export type QuickPictures = string | readonly string[];

/** `P`: what its caller sends as pictures. */
export interface QuickSession<P extends QuickPictures = string> {
  /** False: no child waits and none could be started. */
  start(): boolean | void;
  /** `picture`: JPEGs in base64 that go with the question, in this order. `purpose`: what the work log calls a question that is
   *  not the session's usual one. */
  ask(prompt: string, onText: (chunk: string) => void, picture?: P, purpose?: AiPurpose): Promise<QuickOutcome>;
  interrupt(): void;
  /** `why`: what the work log says of a turn that this cuts off. */
  stop(why?: AiWhy): Promise<void>;
}

interface Job {
  prompt: string;
  purpose?: AiPurpose;
  pictures: readonly string[];
  onText: (chunk: string) => void;
  resolve: (outcome: QuickOutcome) => void;
  firstText?: unknown;
  settled?: true;
}
/** `spentUsd`: Claude reports the cost as the total of the process so far. */
interface Child { proc: QuickChild; model: string; spentUsd: number; turns: number; off: () => void }
/** The turn the child is working on. `job` goes when its question ended before the turn did. `side`: its question had a purpose of its own. */
interface Turn { job: Job | null; side: boolean; watchdog: unknown; record: ReturnType<typeof logAiCall>; cut?: true; late?: true }

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `up`: a child is there, so a question starts none. */
export function createQuickSession(d: QuickSessionDeps): QuickSession<QuickPictures> & { up(): boolean } {
  const spawn = d.spawn ?? ChatProcess.spawn;
  const record = d.record ?? logAiCall;
  const setTimer = d.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearTimer = d.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const name = d.name ?? "quick";
  const log = (text: string) => d.log(`${name}: ${text}`);
  const turnsPerChild = d.turnsPerChild ?? TURNS_PER_CHILD;
  const limits = d.limits ?? { firstTextMs: FIRST_TEXT_MS, pictureMs: FIRST_TEXT_PICTURE_MS, turnMs: TURN_MS };
  let child: Child | null = null;
  let turn: Turn | null = null;
  /** A question not sent yet: an earlier turn still has to end. */
  let waiting: Job | null = null;
  let exits = 0;
  let pause: unknown;
  let gone: Promise<unknown> = Promise.resolve();

  const settle = (job: Job, outcome: QuickOutcome): void => {
    if (job.settled) return;
    job.settled = true;
    clearTimer(job.firstText);
    if (waiting === job) waiting = null;
    if (turn?.job === job) turn.job = null;
    job.resolve(outcome);
  };

  /** Forgets the child and its turn, and ends the process. */
  const retire = (c: Child, why: AiWhy | null): void => {
    child = null;
    c.off();
    if (turn) {
      clearTimer(turn.watchdog);
      turn.record({ why: turn.late ? "timeout" : why, costUsd: null });
      if (turn.job) settle(turn.job, "failed");
      turn = null;
    }
    gone = Promise.all([gone, c.proc.stop().catch((err) => log(`stopping the child failed: ${msg(err)}`))]);
  };

  /** The child ended, or is ending, without being asked to. */
  const lose = (c: Child, cause: string): void => {
    if (child !== c) return;
    log(`the child is gone: ${cause}`);
    retire(c, turn?.cut ? null : "other");
    if (++exits >= EXITS_BEFORE_PAUSE && pause === undefined) pause = setTimer(() => (pause = undefined), PAUSE_MS);
    pump();
  };

  const onEvent = (c: Child, e: UiEvent): void => {
    if (child !== c || !turn) return;
    if (e.type === "delta") {
      const job = turn.job;
      if (!job || e.kind !== "text" || !e.text) return;
      clearTimer(job.firstText);
      job.onText(e.text);
    } else if (e.type === "turn_end") {
      const { job, side, watchdog, record: ended, cut, late } = turn;
      clearTimer(watchdog);
      turn = null;
      c.turns++;
      if (!e.isError) exits = 0;
      // An interrupted turn may end as an error; that says nothing about the child.
      const broken = e.isError && !cut;
      const why = broken ? whyOf([e.error?.text, ...(e.error?.errors ?? [])].join(" ")) : null;
      if (why) log(`the turn ended with an error: ${e.subtype} (${why})`);
      ended({ why: late ? "timeout" : why, costUsd: Math.max(0, e.costUsd - c.spentUsd) });
      c.spentUsd = Math.max(c.spentUsd, e.costUsd);
      if (job) settle(job, broken ? "failed" : "done");
      if (broken) retire(c, why);
      // The question that cut a side turn must not wait for a new child on top: the end of its own turn replaces this one.
      else if (c.turns >= turnsPerChild && !(side && waiting)) {
        retire(c, null);
        start();
      }
      pump();
    }
  };

  function start(): boolean {
    if (child || pause !== undefined) return child !== null;
    try {
      const env: Record<string, string> = { ...d.env(), MAX_THINKING_TOKENS: "0" };
      const model = d.model();
      const argv = [
        d.claudeBin(), "-p", "--model", model,"--effort", "low", "--input-format", "stream-json", "--output-format", "stream-json",
        "--verbose", "--include-partial-messages", ...isolationArgs({ systemPrompt: d.system, bare: Boolean(env.ANTHROPIC_API_KEY) }),
      ];
      const c: Child = { proc: spawn(argv, { cwd: d.cwd(), env }), model, spentUsd: 0, turns: 0, off: () => {} };
      child = c;
      const offEvent = c.proc.onEvent((e) => onEvent(c, e));
      const offExit = c.proc.onExit((exit) => lose(c, `exit ${exit.code ?? exit.signal} (${exit.reason})`));
      c.off = () => (offEvent(), offExit());
    } catch (err) {
      log(`starting claude failed: ${msg(err)}`);
    }
    return child !== null;
  }

  /** Sends the waiting question once the child is free. */
  function pump(): void {
    const job = waiting;
    if (!job || turn) return;
    start();
    const c = child;
    if (!c) return settle(job, "failed");
    waiting = null;
    turn = {
      job,
      side: job.purpose !== undefined,
      watchdog: setTimer(() => {
        log(`a turn did not end within ${limits.turnMs} ms`);
        retire(c, "timeout");
        start();
        pump();
      }, limits.turnMs),
      record: record(job.purpose ?? d.purpose ?? "voice_command", c.model, limits.turnMs),
    };
    try {
      const images = job.pictures.map((data) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data } }));
      c.proc.send(sealPrompt(job.prompt), crypto.randomUUID(), images);
    } catch (err) {
      log(`sending to the child failed: ${msg(err)}`);
      retire(c, "other");
    }
  }

  /** Ends the running question, and tells the child to stop working on it. */
  const end = (outcome: "dropped" | "failed"): void => {
    const job = waiting ?? turn?.job;
    if (!job) return;
    const sent = turn?.job === job;
    settle(job, outcome);
    const c = child;
    if (!sent || !c || !turn) return;
    turn.cut = true;
    c.proc.interrupt().then(
      // Anything but an ack means the process is ending.
      (got) => got !== "ack" && lose(c, `interrupt answered by ${got}`),
      (err) => lose(c, `interrupt failed: ${msg(err)}`),
    );
  };

  return {
    start,
    up: () => child !== null,
    ask(prompt, onText, picture, purpose) {
      end("dropped");
      return new Promise((resolve) => {
        const pictures = typeof picture === "string" ? [picture] : (picture ?? []);
        const job: Job = { prompt, purpose, pictures, onText, resolve };
        const most = pictures.length ? limits.pictureMs : limits.firstTextMs;
        job.firstText = setTimer(() => {
          log(`no text within ${most} ms`);
          if (turn?.job === job) turn.late = true;
          end("failed");
        }, most);
        waiting = job;
        pump();
      });
    },
    interrupt: () => end("dropped"),
    async stop(why) {
      const job = waiting ?? turn?.job;
      if (job) settle(job, "dropped");
      if (child) retire(child, why ?? null);
      clearTimer(pause);
      pause = undefined;
      exits = 0;
      await gone;
    },
  };
}
