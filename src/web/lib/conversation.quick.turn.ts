import { echoOf, INTERRUPT_MARK } from "@/lib/conversation.bargein.ts";
import type { Judged } from "@/lib/conversation.gate.ts";
import { pauseWords } from "@/lib/conversation.pause.ts";
import { createQuick, type Answered } from "@/lib/conversation.quick.ts";
import { CONV, endWords } from "@/lib/conversation.vad.ts";
import { postQuick, setQuickRow, stashNote, withNote, type QuickRowState } from "@/lib/quick.client.ts";
import { loadPast } from "@/lib/quick.past.ts";
import { stepSay, whySay } from "@/lib/quick.say.ts";
import type { QuickOut } from "../../voice/quick.types.ts";
import { isStopWord } from "../../voice/quick.words.ts";

// What a quick answer does to the conversation's turns (T-2373): which words go to the manager, with which note, and what the row shows.

/** What the turn being spoken got: a note to send with it (`turn`: the order whose note or words it carries, so the dashboard
 *  waits to be told), or (`order`) steps that carry its words until they are over. `said`: a quick sentence answers it aloud. */
export interface Taken { note?: string; turn?: number; order?: number; said?: boolean }

interface Run {
  /** His words, when the turn was ended for the order; absent when it went on and they go with the turn. */
  words?: Promise<string | null>;
  /** The last answer's note; null = over without one; absent = still running. */
  note?: string | null;
  /** He spoke on: the words go with his turn, which may be gone before the order is over. */
  inTurn?: boolean;
  /** The words the order was given with; the final ones may be longer. */
  had: string;
}

export function createQuickTurns(d: {
  managerId: string;
  /** Ends the turn being spoken, now. */
  cut(): void;
  send(text: string): void | Promise<boolean | void | { failed: string }>;
  /** The words of an order that was not carried out whole went out (`failed` null) or did not. */
  sent(failed: string | null): void;
  /** Ms since a voice that may not be his was heard; undefined when none was. */
  otherMs(): number | undefined;
}) {
  /** One per conversation: nothing of an ended one reaches the next. */
  let session = 0;

  /** Orders that ended with a note the dashboard has not yet been told about. */
  const owed = new Set<number>();
  /** The note of `turn` can no longer go with his words: the dashboard tells the manager itself. */
  const untold = (turn: number): void => { if (owed.delete(turn)) report("untold", turn); };
  /** The dashboard's list of ended orders changes with what it hears. */
  const report = (what: "told" | "untold", turn: number): void => void quick.report(what, turn).then(() => loadPast(d.managerId));

  /** Sends words with the note of what was already said or done (`turn`: of that ended order); null when accepted, else the
   *  reason ("" = none known). */
  async function send(message: string, note?: string, turn?: number): Promise<string | null> {
    // The note names the order, so the chat shows this message instead of it.
    if (note) stashNote(d.managerId, message, note, turn === undefined ? undefined : `${quick.page}:${turn}`);
    // Out of `owed` before the await: an end meanwhile must not say untold about words on their way.
    const owes = turn !== undefined && owed.delete(turn);
    // The message carries an order's words or its note: the dashboard is told once it is accepted.
    const carries = turn !== undefined && (owes || !!runs.get(turn)?.inTurn);
    const ok = await (async () => d.send(message))().catch((err: unknown) => { console.warn(`quick: sending to ${d.managerId} failed`, err); return false; });
    const failed = ok === false ? "" : typeof ok === "object" && ok !== null ? ok.failed : null;
    // A note the send never picked up must not join later words.
    if (failed !== null && note) withNote(d.managerId, message, undefined);
    if (failed === null ? carries : owes) report(failed === null ? "told" : "untold", turn!);
    return failed;
  }

  let mine: Taken = {};
  /** His words so far are being judged while he speaks on (soFar). */
  let asking = false;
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
    // Ended meanwhile: end() has said untold.
    if (g !== session) return;
    if (!text) return untold(turn);
    const failed = await send(text, run.note, turn);
    if (g === session) d.sent(failed);
  }

  const moved = (): void => quick.moving([...runs.values()].some((r) => r.note === undefined));

  /** How the shown order stands by its answers, whatever he asked for meanwhile. */
  let real: QuickRowState["end"] = null;

  /** The row's button. */
  function stopRow(): void {
    if (row && !row.end) void quick.stop().catch(() => {}); // warned in onStop
  }

  /** Every stop, by button or voice: the row says stopped, and runs again if the dashboard did not get it. */
  function onStop(sent: Promise<unknown>): void {
    if (!row || row.end) return;
    const [g, turn] = [session, shown];
    show({ ...row, end: { how: "stopped" } });
    void sent.catch((err: unknown) => {
      console.warn(`quick: stopping on ${d.managerId} failed`, err);
      if (g === session && turn === shown && row?.end?.how === "stopped") show({ ...row, end: real });
    });
  }

  function progress(out: QuickOut, turn: number, heard: string, inTurn: boolean): void {
    if (turn < shown) return;
    shown = turn;
    const before = row?.turn === turn ? row : null;
    real = out.more ? null : out.kind === "steps" && !out.note ? { how: "done" } : { how: "not-done", why: whySay(out.why, out.who, out.about) };
    // A shortcut reads by the app opened ahead of it.
    const did = out.did ?? [], unsure = out.unsure ?? [];
    show({
      managerId: d.managerId, turn, page: quick.page, ...(inTurn && { inTurn }), heard: before?.heard ?? heard, mac: out.mac || before?.mac || "", end: before?.end?.how === "stopped" ? before.end : real, stop: stopRow,
      step: out.more && out.line ? stepSay(out.line, [...did, ...unsure]) : null,
      did: out.did?.map((line, i) => stepSay(line, did.slice(0, i))) ?? before?.did ?? [],
      unsure: out.kind === "steps" ? unsure.map((line, i) => stepSay(line, [...did, ...unsure.slice(0, i)])) : before?.unsure ?? [],
    });
  }

  function onOut(out: QuickOut, of: Answered): void {
    let run = runs.get(of.turn);
    if (!run && out.kind !== "steps") {
      // pass and hold keep the usual pause; a say ends the turn at once, unless he is already speaking on.
      if (out.note) mine = { ...mine, note: out.note, turn: undefined };
      if (out.kind === "say") mine.said = true;
      if (out.kind === "say" && !of.spokeOn) d.cut();
      return;
    }
    const first = !run;
    if (!run) runs.set(of.turn, (run = { had: of.text, ...(of.spokeOn && { inTurn: true }) }));
    // A note still to go out takes his words with it.
    progress(out, of.turn, of.text, !!run.inTurn || (!out.more && !!out.note));
    if (!out.more) {
      run.note = out.note ?? null;
      if (out.note) owed.add(of.turn);
      else owed.delete(of.turn);
    }
    moved();
    if (first) {
      if (of.spokeOn) {
        // His turn holds more than the order: it goes as usual, saying what is already being done.
        tail = of.turn;
        mine.turn = of.turn;
        const steps = [...(out.did ?? []), ...(out.unsure ?? []).map((step) => `${step} (sent, not sure)`), ...(out.line ? [out.line] : [])];
        mine.note = out.note ?? `Already being done on his Mac (${out.mac}) by voice, from the start of these words: ${steps.join("; ")}`;
      } else {
        mine.order = of.turn;
        d.cut();
      }
      return;
    }
    if (out.note && tail === of.turn) mine = { ...mine, note: out.note, turn: of.turn };
    else if (run.inTurn) untold(of.turn); // his words went out without it
    void flush(of.turn);
  }

  function onLost(turn: number): void {
    runs.delete(turn);
    moved();
    if (row && turn === shown) show({ ...row, step: null, end: { how: "lost" } });
  }

  const quick = createQuick({ managerId: d.managerId, call: postQuick, now: () => Date.now(), otherMs: d.otherMs, onLost, onStop,
    onOut: (out, of) => onOut(out, asking ? { ...of, spokeOn: true } : of) });

  return {
    send,
    start(): void {
      show(null);
      quick.begin();
    },
    /** He starts to speak. */
    speech(): void {
      quick.reset();
      // A turn that was given up (never sent) takes its note with it.
      if (mine.turn !== undefined) untold(mine.turn);
      mine = {};
      tail = null;
      // A stopped order that is still followed stays on screen: its next answer must not read as done.
      if (row?.end && !(runs.has(shown) && runs.get(shown)!.note === undefined)) show(null);
      quick.begin();
    },
    /** The live words and the pause so far; not for words that steer the conversation or echo the reply he talks over. */
    beat({ heard, heardAt, quiet, echo }: { heard: string; heardAt: number | null; quiet: number | null; echo: string | null }): void {
      if (asking) return; // his next word would throw the question away
      if (endWords(heard) || pauseWords(heard) || (this.moving() && isStopWord(heard)) || (echo && echoOf(heard, echo))) return;
      // Words older than the speech they stand for are only its first part: nothing is asked about them.
      const fresh = heardAt !== null && Date.now() - (quiet ?? 0) - heardAt <= CONV.LIVE_STALE_MS;
      quick.beat({ text: heard, textAt: fresh ? heardAt : null, quietMs: quiet ?? 0 });
    },
    heard: quick.heard,
    moving: (): boolean => [...runs.values()].some((r) => r.note === undefined),
    /** The order the turn was answered with, when that is known already. */
    order: (): number | undefined => mine.order,
    /** What the turn got; waits for an answer that is on its way. `ask`: its final words, asked about when nobody has judged them
     *  yet; null when no verdict is needed. */
    async take(ask: string | null): Promise<Taken & { judged: Judged }> {
      await (ask === null ? quick.settle() : quick.judge(ask));
      const got = { ...mine, judged: quick.judged() };
      mine = {};
      tail = null;
      return got;
    },
    /** The verdict on his words so far; his turn goes on, and carries what they already set off. */
    async soFar(text: string): Promise<Judged> {
      asking = true;
      await quick.judge(text);
      asking = false;
      return quick.judged();
    },
    /** The turn of order `turn` ended: its words wait for the outcome. */
    hold(turn: number, words: Promise<string | null>): void {
      mine = {};
      const g = session;
      const run = runs.get(turn);
      // The row then says what his message says, and so does the order the dashboard keeps.
      void words.then((text) => {
        const heard = text?.replace(INTERRUPT_MARK, "").trim();
        if (!heard) return;
        if (g === session && row?.turn === turn) show({ ...row, heard });
        if (run && !run.inTurn && heard !== run.had) quick.words(turn, heard);
      });
      if (!run) return;
      run.words = words;
      void flush(turn);
    },
    end(): void {
      session++;
      quick.end();
      for (const turn of owed) untold(turn);
      runs.clear();
      mine = {};
      moved();
      show(null);
    },
  };
}
