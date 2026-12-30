/**
 * One `claude -p` child that is already running and waits, so an answer to spoken words starts without the start-up time
 * of a new process (T-2373). It takes one question at a time, and a question never waits long for an answer: every
 * failure is "failed", which the caller treats as "leave it to the manager", and the next question starts a new child.
 */
import { isolationArgs, sealPrompt, whyOf } from "../claude/claude.oneshot.ts";
import { ChatProcess } from "../host/chat.process.ts";
import type { UiEvent } from "../host/chat.events.ts";

/** Later than this, the spoken answer is no quicker than the usual way. */
const FIRST_TEXT_MS = 2_500;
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
  log(text: string): void;
}

export interface QuickSession {
  start(): void;
  ask(prompt: string, onText: (chunk: string) => void): Promise<QuickOutcome>;
  interrupt(): void;
  stop(): Promise<void>;
}

interface Job {
  prompt: string;
  onText: (chunk: string) => void;
  resolve: (outcome: QuickOutcome) => void;
  firstText?: unknown;
  settled?: true;
}
interface Child { proc: QuickChild; turns: number; off: () => void }
/** The turn the child is working on. `job` goes when its question ended before the turn did. */
interface Turn { job: Job | null; watchdog: unknown; cut?: true }

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createQuickSession(d: QuickSessionDeps): QuickSession {
  const spawn = d.spawn ?? ChatProcess.spawn;
  const setTimer = d.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearTimer = d.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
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
  const retire = (c: Child): void => {
    child = null;
    c.off();
    if (turn) {
      clearTimer(turn.watchdog);
      if (turn.job) settle(turn.job, "failed");
      turn = null;
    }
    gone = Promise.all([gone, c.proc.stop().catch((err) => d.log(`quick: stopping the child failed: ${msg(err)}`))]);
  };

  /** The child ended, or is ending, without being asked to. */
  const lose = (c: Child, cause: string): void => {
    if (child !== c) return;
    d.log(`quick: the child is gone: ${cause}`);
    retire(c);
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
      const { job, watchdog, cut } = turn;
      clearTimer(watchdog);
      turn = null;
      c.turns++;
      if (!e.isError) exits = 0;
      // An interrupted turn may end as an error; that says nothing about the child.
      const broken = e.isError && !cut;
      if (broken) d.log(`quick: the turn ended with an error: ${e.subtype} (${whyOf([e.error?.text, ...(e.error?.errors ?? [])].join(" "))})`);
      if (job) settle(job, broken ? "failed" : "done");
      if (broken) retire(c);
      else if (c.turns >= TURNS_PER_CHILD) {
        retire(c);
        start();
      }
      pump();
    }
  };

  function start(): void {
    if (child || pause !== undefined) return;
    try {
      const env: Record<string, string> = { ...d.env(), MAX_THINKING_TOKENS: "0" };
      const argv = [
        d.claudeBin(), "-p", "--model", d.model(), "--effort", "low", "--input-format", "stream-json", "--output-format", "stream-json",
        "--verbose", "--include-partial-messages", ...isolationArgs({ systemPrompt: d.system, bare: Boolean(env.ANTHROPIC_API_KEY) }),
      ];
      const c: Child = { proc: spawn(argv, { cwd: d.cwd(), env }), turns: 0, off: () => {} };
      child = c;
      const offEvent = c.proc.onEvent((e) => onEvent(c, e));
      const offExit = c.proc.onExit((exit) => lose(c, `exit ${exit.code ?? exit.signal} (${exit.reason})`));
      c.off = () => {
        offEvent();
        offExit();
      };
    } catch (err) {
      d.log(`quick: starting claude failed: ${msg(err)}`);
    }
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
      watchdog: setTimer(() => {
        d.log(`quick: a turn did not end within ${TURN_MS} ms`);
        retire(c);
        start();
        pump();
      }, TURN_MS),
    };
    try {
      c.proc.send(sealPrompt(job.prompt), crypto.randomUUID());
    } catch (err) {
      d.log(`quick: sending to the child failed: ${msg(err)}`);
      retire(c);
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
    ask(prompt, onText) {
      end("dropped");
      return new Promise((resolve) => {
        const job: Job = { prompt, onText, resolve };
        job.firstText = setTimer(() => {
          d.log(`quick: no text within ${FIRST_TEXT_MS} ms`);
          end("failed");
        }, FIRST_TEXT_MS);
        waiting = job;
        pump();
      });
    },
    interrupt: () => end("dropped"),
    async stop() {
      const job = waiting ?? turn?.job;
      if (job) settle(job, "dropped");
      if (child) retire(child);
      clearTimer(pause);
      pause = undefined;
      exits = 0;
      await gone;
    },
  };
}
