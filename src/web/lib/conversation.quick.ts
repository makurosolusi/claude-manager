import { soundsOpen } from "@/lib/conversation.endpoint.ts";
import { sameWords, type Judged } from "@/lib/conversation.gate.ts";
import type { QuickCall, QuickOut } from "../../voice/quick.types.ts";
import { isStopWord } from "../../voice/quick.words.ts";

// When the page asks the waiting session early ("hint"), lets its answer out ("go") and throws it away (T-2358 part B). No timers: the
// loop's beat is the only clock.

export const HINT_MS = 350;
export const GO_MS = 800;
export const ANSWER_MS = 4_000;
/** How long the end of a turn waits for a verdict on words nobody judged while he spoke. */
export const JUDGE_MS = 1_500;
export const MORE_RETRY_MS = 1_000;
export const MORE_TRIES = 5;
/** How often a told or untold that did not arrive is sent again; after that the dashboard tells the manager by itself. */
export const REPORT_RETRIES = 3;
/** What an answer belongs to: the hint's number and words, and whether he spoke on after go. */
export interface Answered { turn: number; text: string; spokeOn: boolean }

/** The hint that still counts. `goAt` is null until go; `dropped` = he spoke on after go, the answer still decides. */
interface Open {
  turn: number;
  text: string;
  key: string;
  goAt: number | null;
  dropped: boolean;
  /** Settles with the answer to go. */
  answer?: Promise<void>;
}

/** Case and sentence punctuation are not new words; a late full stop must not ask twice. */
const keyOf = (text: string): string => text.toLowerCase().replace(/[.,!?…;:]+(?=\s|$)/gu, "");

export function createQuick(d: {
  managerId: string;
  call(c: QuickCall): Promise<QuickOut>;
  now(): number;
  /** Ms since a voice that may not be his was heard; undefined when none was. */
  otherMs?(): number | undefined;
  onOut(out: QuickOut, of: Answered): void;
  /** The steps of `turn` can no longer be followed. */
  onLost?(turn: number): void;
  /** A stop was asked for, by button, voice or the conversation's end; `sent` rejects when it did not arrive. */
  onStop?(sent: Promise<unknown>): void;
  wait?(ms: number): Promise<void>;
}) {
  const wait = d.wait ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); }));
  /** One per conversation; the dashboard counts turns under it. */
  const page = crypto.randomUUID();
  /** Turns whose steps still run, with their words. */
  const running = new Map<number, string>();
  let turn = 0;
  let open: Open | null = null;
  let answered = false;
  /** The words answered "pass" or "hold" in this pause. */
  let passed: string | null = null;
  /** Whether the turn's words are for the manager. Once `answered` nothing lowers it. */
  let judged: Judged = "none";
  /** The words `judged` is about. */
  let judgedText = "";
  /** The turn's last verdict was "hold". */
  let held = false;
  let lastQuiet = 0;
  let moves = false;
  let stopSent = false;

  const call = (what: QuickCall["do"], n: number, text?: string): Promise<QuickOut> => {
    const otherMs = what === "hint" || what === "go" ? d.otherMs?.() : undefined;
    return d.call({ do: what, managerId: d.managerId, page, turn: n, ...(text === undefined ? {} : { text }), ...(otherMs === undefined ? {} : { otherMs }) });
  };
  // A lost drop costs nothing: the next hint's higher number replaces the old one.
  const drop = (n: number): void => void call("drop", n).catch(() => {});

  /** Throws the prepared answer away; after go it still waits for the answer. */
  function cancel(): void {
    if (!open || open.dropped) return;
    drop(open.turn);
    if (open.goAt === null) open = null;
    else open.dropped = true;
  }

  /** A question ended without a verdict: an earlier "hold" stays, so words judged not for the manager don't go out unjudged. */
  const without = (as: Judged): Judged => (held ? "hold" : as);

  function take(n: number, out: QuickOut): void {
    if (open?.turn !== n) return;
    const of: Answered = { turn: n, text: open.text, spokeOn: open.dropped };
    if (out.kind === "say" || out.kind === "steps") {
      answered = true;
      judged = "pass";
    } else if (!open.dropped) {
      // Of words he has spoken on after, only the first part was judged: that says nothing about the whole.
      passed = open.key;
      judged = out.busy ? without("busy") : out.late ? without("late") : out.kind;
      held = judged === "hold";
      judgedText = open.text;
    }
    open = null;
    const follows = out.kind === "steps" && out.more === true;
    if (follows) running.set(n, of.text);
    d.onOut(out, of);
    if (follows) void follow(n);
  }

  /** Asks how far the steps of `n` are until they are over, the conversation ends or they are out of reach. */
  async function follow(n: number): Promise<void> {
    let fails = 0;
    for (let text = running.get(n); text !== undefined; text = running.get(n)) {
      let out: QuickOut;
      try {
        out = await call("more", n);
        fails = 0;
      } catch (err) {
        if (++fails < MORE_TRIES) { await wait(MORE_RETRY_MS); continue; }
        console.warn(`quick: the steps of turn ${n} could not be followed`, err);
        if (running.delete(n)) d.onLost?.(n);
        return;
      }
      if (!running.has(n)) return;
      if (!out.more) running.delete(n);
      d.onOut(out, { turn: n, text, spokeOn: false });
    }
  }

  /** The turn ends: a hint without go is thrown away, a go without answer is waited for, at most until ANSWER_MS after it. */
  async function settle(): Promise<void> {
    if (!open) return;
    if (open.goAt === null) return cancel();
    const n = open.turn;
    await Promise.race([open.answer, wait(Math.max(0, open.goAt + ANSWER_MS - d.now())).then(() => slow(n))]);
  }

  /** The turn ends with `text`: when nobody has judged that sentence it is asked about once, for at most JUDGE_MS. */
  async function judge(text: string): Promise<void> {
    if (open && open.goAt !== null) await settle();
    const other = (judged === "pass" || judged === "hold") && !sameWords(judgedText, text);
    if (answered || (judged !== "none" && !other)) return cancel();
    const key = keyOf(text);
    const asked = open?.key === key ? open : hint(text, key);
    go(asked, text);
    await Promise.race([asked.answer, wait(JUDGE_MS).then(() => slow(asked.turn))]);
  }

  /** Asks for the movement to stop. */
  const stop = (): Promise<unknown> => {
    const sent = call("stop", [...running.keys()].at(-1) ?? turn);
    d.onStop?.(sent);
    return sent;
  };

  /** Whether the turn's note went out with his words. */
  async function report(what: "told" | "untold", n: number): Promise<void> {
    for (let again = 0; ; again++) {
      try {
        await call(what, n);
        return;
      } catch (err) {
        if (again === REPORT_RETRIES) return console.warn(`quick: ${what} for turn ${n} did not arrive`, err);
        await wait(MORE_RETRY_MS);
      }
    }
  }

  // Silent: an unheard leave means an older or unreachable dashboard, where go failed the same way.
  const leave = (n: number): void => void call("leave", n).catch(() => {});

  /** His final words for the order of `n`, for what the dashboard keeps of it. */
  const words = (n: number, text: string): void =>
    void call("words", n, text).catch((err: unknown) => console.warn(`quick: the final words of turn ${n} did not arrive`, err));

  /** The conversation is over: what still moves is stopped and no longer followed. */
  function end(): void {
    if (open && open.goAt !== null) {
      leave(open.turn);
      open = null;
    }
    reset();
    if (running.size) void stop().catch((err: unknown) => console.warn("quick: the stop at the end did not arrive", err));
    running.clear();
  }

  /** Lets the waiting session get ready. Silent: without it the hint starts the session. */
  const begin = (): void => void call("start", turn).catch(() => {});

  /** No answer to go: today's path takes over, so what began under the turn is cancelled. */
  function fail(n: number, as: Judged = "late"): void {
    if (open?.turn !== n) return;
    leave(n);
    const left = without(as); // before take, which reads this pass as a verdict
    take(n, { kind: "pass", mac: "" });
    // The lost go may have moved something: asking again in this turn could run the order twice.
    answered = true;
    judged = left;
  }

  /** No answer in time. While an order of his moves, that is what the question waits for. */
  const slow = (n: number): void => fail(n, moves ? "busy" : "late");

  function hint(text: string, key: string): Open {
    judged = "none";
    open = { turn: ++turn, text, key, goAt: null, dropped: false };
    // Silent: if the session is gone, go fails too and is handled there.
    void call("hint", turn, text).catch(() => {});
    return open;
  }

  function go(asked: Open, text: string): void {
    asked.goAt = d.now();
    const n = asked.turn;
    // A rejected go is today's path (404 and 500 are expected from an older dashboard).
    asked.answer = call("go", n, text).then((out) => take(n, out), () => fail(n));
  }

  function beat(i: { text: string; textAt: number | null; quietMs: number }): void {
    if (open?.goAt != null && d.now() - open.goAt >= ANSWER_MS) slow(open.turn);
    // Less quiet than last time: he spoke between two slow beats.
    const spoke = i.quietMs < HINT_MS || i.quietMs < lastQuiet;
    lastQuiet = i.quietMs;
    if (spoke) {
      passed = null;
      if (!answered) judged = "none";
      cancel();
    }
    if (i.quietMs < HINT_MS || answered || (open && open.goAt !== null)) return;
    if (i.textAt === null || soundsOpen(i.text)) return cancel();
    const text = i.text.trim();
    const key = keyOf(text);
    if (!open && key === passed) return;
    const asked = open?.key === key ? open : hint(text, key);
    if (i.quietMs < GO_MS) return;
    go(asked, text);
  }

  function heard(text: string): "stop" | null {
    if (!moves || !isStopWord(text)) return null;
    if (!stopSent) {
      stopSent = true;
      // A stop that did not arrive is sent again with his next words.
      void stop().catch(() => { stopSent = false; });
    }
    return "stop";
  }

  function moving(on: boolean): void {
    moves = on;
    if (!on) stopSent = false;
  }

  function reset(): void {
    cancel();
    open = null;
    answered = false;
    passed = null;
    judged = "none";
    held = false;
    lastQuiet = 0;
  }

  return { page, begin, beat, heard, moving, reset, settle, judge, judged: (): Judged => judged, stop, end, report, words };
}
