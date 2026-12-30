import { soundsOpen } from "@/lib/conversation.endpoint.ts";
import type { QuickCall, QuickOut } from "../../voice/quick.types.ts";
import { isStopWord } from "../../voice/quick.words.ts";

// When the page asks the waiting session early ("hint"), lets its answer out ("go") and throws it away (T-2358 part B). No timers: the
// loop's beat is the only clock.

export const HINT_MS = 350;
export const GO_MS = 800;
export const ANSWER_MS = 4_000;

/** The hint that still counts. `goAt` is null until go; `dropped` = he spoke on after go, the answer still decides. */
interface Open {
  turn: number;
  text: string;
  key: string;
  goAt: number | null;
  dropped: boolean;
}

/** Case and sentence punctuation are not new words; a late full stop must not ask twice. */
const keyOf = (text: string): string => text.toLowerCase().replace(/[.,!?…;:]+(?=\s|$)/gu, "");

export function createQuick(d: { managerId: string; call(c: QuickCall): Promise<QuickOut>; now(): number; onOut(out: QuickOut): void }) {
  let turn = 0;
  let open: Open | null = null;
  let answered = false;
  /** The words answered "pass" in this pause. */
  let passed: string | null = null;
  let lastQuiet = 0;
  let moves = false;
  let stopSent = false;

  const call = (what: QuickCall["do"], n: number, text?: string): Promise<QuickOut> =>
    d.call({ do: what, managerId: d.managerId, turn: n, ...(text === undefined ? {} : { text }) });
  // A lost drop costs nothing: the next hint's higher number replaces the old one.
  const drop = (n: number): void => void call("drop", n).catch(() => {});

  /** Throws the prepared answer away; after go it still waits for the answer. */
  function cancel(): void {
    if (!open || open.dropped) return;
    drop(open.turn);
    if (open.goAt === null) open = null;
    else open.dropped = true;
  }

  function take(n: number, out: QuickOut): void {
    if (open?.turn !== n) return;
    if (out.kind !== "pass") answered = true;
    else if (!open.dropped) passed = open.key;
    open = null;
    d.onOut(out);
  }

  /** No answer to go: today's path takes over. */
  function fail(n: number): void {
    if (open?.turn !== n) return;
    if (!open.dropped) drop(n);
    take(n, { kind: "pass", mac: "" });
  }

  function hint(text: string, key: string): Open {
    open = { turn: ++turn, text, key, goAt: null, dropped: false };
    // Silent: if the session is gone, go fails too and is handled there.
    void call("hint", turn, text).catch(() => {});
    return open;
  }

  function beat(i: { text: string; textAt: number | null; quietMs: number }): void {
    if (open?.goAt != null && d.now() - open.goAt >= ANSWER_MS) fail(open.turn);
    // Less quiet than last time: he spoke between two slow beats.
    const spoke = i.quietMs < HINT_MS || i.quietMs < lastQuiet;
    lastQuiet = i.quietMs;
    if (spoke) {
      passed = null;
      cancel();
    }
    if (i.quietMs < HINT_MS || answered || (open && open.goAt !== null)) return;
    if (i.textAt === null || soundsOpen(i.text)) return cancel();
    const text = i.text.trim();
    const key = keyOf(text);
    if (!open && key === passed) return;
    const asked = open?.key === key ? open : hint(text, key);
    if (i.quietMs < GO_MS) return;
    asked.goAt = d.now();
    const n = asked.turn;
    call("go", n, text).then((out) => take(n, out), () => fail(n));
  }

  function heard(text: string): "stop" | null {
    if (!moves || !isStopWord(text)) return null;
    if (!stopSent) {
      stopSent = true;
      // A stop that did not arrive is sent again with his next words.
      void call("stop", turn).catch(() => { stopSent = false; });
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
    lastQuiet = 0;
  }

  return { beat, heard, moving, reset };
}
