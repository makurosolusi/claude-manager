import { echoOf } from "@/lib/conversation.bargein.ts";
import { pauseWords } from "@/lib/conversation.pause.ts";
import { createQuick, type Answered } from "@/lib/conversation.quick.ts";
import { CONV, endWords } from "@/lib/conversation.vad.ts";
import { postQuick, setQuickRow, stashNote, type QuickRowState } from "@/lib/quick.client.ts";
import { stepSay, whySay } from "@/lib/quick.say.ts";
import type { QuickOut } from "../../voice/quick.types.ts";
import { isStopWord } from "../../voice/quick.words.ts";

// What a quick answer does to the conversation's turns (T-2373): which words go to the manager, with which note, and what the row shows.

/** What the turn being spoken got: a note to send with it, or (`order`) steps that carry its words until they are over. */
export interface Taken { note?: string; order?: number }

interface Run {
  /** His words, when the turn was ended for the order; absent when it went on and they go with the turn. */
  words?: Promise<string | null>;
  /** The last answer's note; null = over without one; absent = still running. */
  note?: string | null;
}

export function createQuickTurns(d: {
  managerId: string;
  /** Ends the turn being spoken, now. */
  cut(): void;
  send(text: string): void | Promise<boolean | void | { failed: string }>;
  /** The words of an order that was not carried out whole went out (`failed` null) or did not. */
  sent(failed: string | null): void;
}) {
  /** One per conversation: nothing of an ended one reaches the next. */
  let session = 0;

  /** Sends words with the note of what was already said or done; null when accepted, else the reason ("" = none known). */
  async function send(message: string, note?: string): Promise<string | null> {
    if (note) stashNote(d.managerId, message, note);
    const ok = await Promise.resolve(d.send(message)).catch((err: unknown) => { console.warn(`quick: sending to ${d.managerId} failed`, err); return false; });
    if (ok === false) return "";
    return typeof ok === "object" && ok !== null ? ok.failed : null;
  }

  let mine: Taken = {};
  /** The turn whose steps run while his spoken turn goes on. */
  let tail: number | null = null;
  const runs = new Map<number, Run>();
  let row: QuickRowState | null = null;

  const show = (next: QuickRowState | null): void => { row = next; setQuickRow(next); };
  /** The row follows the newest order. */
  let shown = 0;

  async function flush(turn: number): Promise<void> {
    const run = runs.get(turn);
    if (!run?.words || run.note === undefined) return;
    runs.delete(turn);
    if (run.note === null) return;
    const g = session;
    const text = await run.words;
    if (!text || g !== session) return;
    const failed = await send(text, run.note);
    if (g === session) d.sent(failed);
  }

  const moved = (): void => quick.moving([...runs.values()].some((r) => r.note === undefined));

  function stopRow(): void {
    if (!row || row.end) return;
    show({ ...row, step: null, end: { how: "stopped" } });
    void quick.stop().catch((err: unknown) => console.warn(`quick: stopping on ${d.managerId} failed`, err));
  }

  function progress(out: QuickOut, turn: number, heard: string): void {
    if (turn < shown) return;
    shown = turn;
    const before = row?.heard === heard ? row : null;
    const end: QuickRowState["end"] = before?.end?.how === "stopped" ? before.end
      : out.more ? null
      : out.kind === "steps" && !out.note ? { how: "done" } : { how: "not-done", why: whySay(out.why, out.who) };
    show({
      managerId: d.managerId, heard, mac: out.mac || before?.mac || "", end, stop: stopRow,
      step: out.more && out.line ? stepSay(out.line) : null,
      did: out.did?.map(stepSay) ?? before?.did ?? [],
      unsure: out.kind === "steps" ? (out.unsure ?? []).map(stepSay) : before?.unsure ?? [],
    });
  }

  function onOut(out: QuickOut, of: Answered): void {
    let run = runs.get(of.turn);
    if (!run && out.kind !== "steps") {
      // pass keeps the usual pause; a say ends the turn at once, unless he is already speaking on.
      if (out.note) mine.note = out.note;
      if (out.kind === "say" && !of.spokeOn) d.cut();
      return;
    }
    progress(out, of.turn, of.text);
    const first = !run;
    if (!run) runs.set(of.turn, (run = {}));
    if (!out.more) run.note = out.note ?? null;
    moved();
    if (first) {
      if (of.spokeOn) {
        // His turn holds more than the order: it goes as usual, saying what is already being done.
        tail = of.turn;
        const steps = [...(out.did ?? []), ...(out.unsure ?? []).map((step) => `${step} (sent, not sure)`), ...(out.line ? [out.line] : [])];
        mine.note = out.note ?? `Already being done on his Mac (${out.mac}) by voice, from the start of these words: ${steps.join("; ")}`;
      } else {
        mine.order = of.turn;
        d.cut();
      }
      return;
    }
    if (tail === of.turn && out.note) mine.note = out.note;
    void flush(of.turn);
  }

  function onLost(turn: number): void {
    runs.delete(turn);
    moved();
    if (row && turn === shown) show({ ...row, step: null, end: { how: "lost" } });
  }

  const quick = createQuick({ managerId: d.managerId, call: postQuick, now: () => Date.now(), onOut, onLost });

  return {
    send,
    start(): void {
      show(null);
      quick.begin();
    },
    /** He starts to speak. */
    speech(): void {
      quick.reset();
      mine = {};
      tail = null;
      if (row?.end) show(null);
      quick.begin();
    },
    /** The live words and the pause so far; not for words that steer the conversation or echo the reply he talks over. */
    beat({ heard, heardAt, quiet, echo }: { heard: string; heardAt: number | null; quiet: number | null; echo: string | null }): void {
      if (endWords(heard) || pauseWords(heard) || (this.moving() && isStopWord(heard)) || (echo && echoOf(heard, echo))) return;
      // Words older than the speech they stand for are only its first part: nothing is asked about them.
      const fresh = heardAt !== null && Date.now() - (quiet ?? 0) - heardAt <= CONV.LIVE_STALE_MS;
      quick.beat({ text: heard, textAt: fresh ? heardAt : null, quietMs: quiet ?? 0 });
    },
    heard: quick.heard,
    moving: (): boolean => [...runs.values()].some((r) => r.note === undefined),
    /** The order the turn was answered with, when that is known already. */
    order: (): number | undefined => mine.order,
    /** What the turn got; waits for an answer that is on its way. */
    async take(): Promise<Taken> {
      await quick.settle();
      const got = mine;
      mine = {};
      tail = null;
      return got;
    },
    /** The turn of order `turn` ended: its words wait for the outcome. */
    hold(turn: number, words: Promise<string | null>): void {
      mine = {};
      const run = runs.get(turn);
      if (!run) return;
      run.words = words;
      void flush(turn);
    },
    end(): void {
      session++;
      quick.end();
      runs.clear();
      mine = {};
      moved();
      show(null);
    },
  };
}
