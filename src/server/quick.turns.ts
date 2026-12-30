import type { QuickCall, QuickOut } from "../voice/quick.types.ts";
import { againPrompt, quickPrompt, quickReader, type QuickFacts, type QuickPart } from "../voice/quick.words.ts";
import { errorText } from "./desktop.deps.ts";
import { createQuickAhead } from "./quick.ahead.ts";
import { LOOKS_MAX, LOST_NOTE, saidNote, waitingText } from "./quick.notes.ts";
import { alertPieces, createOrderRun, type OrderRun, type Turn } from "./quick.order.ts";
import type { QuickPastStore } from "./quick.past.ts";
import type { QuickSession } from "./quick.session.ts";
import type { createQuickSteps } from "./quick.steps.ts";

// Early spoken words become a sentence, steps on this Mac, or "the manager does it" (T-2373). Nothing moves or speaks before go, and
// an order that moved anything never comes back as a plain pass: the manager would do it twice. No words, steps or screens in the log.

export interface QuickTurnsDeps {
  session: QuickSession;
  steps: ReturnType<typeof createQuickSteps>;
  facts(managerId: string): Promise<QuickFacts | null>;
  /** False: he did not hear it. */
  say(managerId: string, text: string, ownerAt: number): Promise<boolean>;
  /** A line the manager reads with its next turn. */
  alert(managerId: string, text: string): void;
  past: Pick<QuickPastStore, "keep" | "drop" | "reword">;
  mac(): string;
  now(): number;
  after(ms: number, fn: () => void): () => void;
  log(line: string): void;
}

/** The page gives up 4 s after go and sends his words to the manager; past this nothing may start any more. */
const GO_MAX_MS = 3_500;
/** A Mac that is closed refuses the first step within this, and then go can still answer pass. */
const REFUSED_MS = 50;
const IDLE_MS = 5 * 60_000;
/** A sentence begun later than this after go would still be on its way when the page gives up. */
const SPEAK_BY_MS = 2_000;

/** How the session's answer ended; "end": after its last step. */
interface Ending { kind: QuickPart["kind"] | "end" | "failed"; text?: string }

/** A late full stop is not a new word. */
const wordsOf = (text: string) => text.toLowerCase().replace(/[.,!?…;:]+(?=\s|$)/gu, "").replace(/\s+/g, " ").trim();

/** `gone`: the page's request; when it is aborted nobody reads the answer. */
export function createQuickTurns(d: QuickTurnsDeps): { handle(call: QuickCall, gone?: AbortSignal): Promise<QuickOut>; open(managerId: string): boolean; stop(): Promise<void> } {
  const ahead = createQuickAhead(d);
  let newest: Turn | null = null;
  /** The one order that may hold the Mac. */
  let running: OrderRun | null = null;
  const orders = new Map<string, OrderRun>();
  /** The highest turn number of each conversation: a late hint must not revive a dropped turn. */
  const highest = new Map<string, number>();
  /** Keys asked about whose order is not known. */
  const lost = new Set<string>();
  let offIdle = () => {};
  /** Turns whose answer came whole: past the deadline they are slow to be spoken, not unjudged. */
  const judged = new WeakSet<Turn>();
  /** Keys of turns a newer one replaced before they were judged: their go may still come. */
  const replaced = new Set<string>();

  const pass = (): QuickOut => ({ kind: "pass", mac: d.mac() });
  const latePass = (): QuickOut => ({ ...pass(), late: true });
  const busyPass = (): QuickOut => ({ ...pass(), busy: true });
  const settle = (t: Turn, out: QuickOut | OrderRun): void => (t.offDeadline(), t.answer.resolve(out));

  /** A turn whose steps have begun is not undone by this. */
  function kill(t: Turn | null, out = pass()): void {
    if (!t || t.dead || t.order) return;
    t.dead = true;
    if (!running) d.session.interrupt(); // else the question in the session is the running order's
    t.opened.resolve();
    settle(t, out);
  }

  /** A newer turn takes the place of the newest one. */
  function replace(t: Turn | null): void {
    if (!t || t.dead || t.order || judged.has(t)) return kill(t);
    replaced.add(t.key);
    kill(t, busyPass());
  }

  function open(call: QuickCall, key: string): Turn {
    replace(newest);
    replaced.delete(key); // asked again with other words
    const t: Turn = {
      key, managerId: call.managerId, page: call.page, turn: call.turn, text: call.text ?? "", goAt: null, dead: false, held: [], order: null,
      opened: Promise.withResolvers(), answer: Promise.withResolvers(), offDeadline: () => {},
    };
    newest = t;
    void run(t, call.otherMs).catch((err) => {
      d.log(`quick turns: a turn of ${t.managerId}: ${errorText(err)}`);
      if (t.order) void t.order.finish({ code: "error" });
      else {
        settle(t, latePass());
        kill(t);
      }
    });
    return t;
  }

  function release(t: Turn): void {
    if (t.goAt !== null || t.dead) return;
    t.goAt = d.now();
    t.offDeadline = d.after(GO_MAX_MS, () => {
      // It waited for the order before it: the manager is to know why nothing happened.
      if (!t.dead) settle(t, { ...(judged.has(t) ? pass() : running ? busyPass() : latePass()), ...(running ? { note: waitingText(d.mac(), running.words) } : {}) });
      kill(t);
    });
    for (const line of t.held) step(t, line);
    t.opened.resolve();
  }

  /** Asks, and hands out the steps as they are written. */
  async function ask(t: Turn, prompt: string): Promise<Ending> {
    const reader = quickReader();
    let end: Ending = { kind: "end" };
    const take = (parts: QuickPart[]) => {
      if (t.dead) return;
      for (const p of parts) {
        if (p.kind !== "step") end = p;
        else if (t.goAt === null) t.held.push(p.line);
        else step(t, p.line);
      }
    };
    if ((await d.session.ask(prompt, (chunk) => take(reader.push(chunk)))) !== "done") return { kind: "failed" };
    take(reader.end());
    return end;
  }

  async function run(t: Turn, otherMs?: number): Promise<void> {
    while (running) await running.ended;
    if (t.dead) return;
    const [facts, screen] = await ahead.read(t.managerId);
    if (t.dead) return;
    const end = await ask(t, quickPrompt(facts, screen, t.text, otherMs));
    // A hold is left out: replaced before its go, the turn must not come out as a pass.
    if (end.kind !== "failed" && end.kind !== "hold") judged.add(t);
    // Not one clean answer, and nothing has moved yet: the manager gets it whole, or on hold nobody does.
    if (!t.order && (end.kind === "pass" || end.kind === "hold" || end.kind === "failed")) t.held = [];
    await t.opened.promise;
    if (t.order) return follow(t, t.order, end);
    if (t.dead) return;
    if (end.kind === "hold") return settle(t, { kind: "hold", mac: d.mac() });
    if (end.kind === "failed") return settle(t, latePass());
    // An idle manager answers better himself.
    const said = end.kind === "say" && !!facts && facts.busy !== null && d.now() - t.goAt! <= SPEAK_BY_MS && (await speak(t, end.text!));
    // A turn that died while speaking was told by `speak` already.
    if (said && !t.dead) t.said = end.text;
    settle(t, said ? { kind: "say", line: end.text!, mac: d.mac(), note: saidNote(end.text!) } : pass());
  }

  /** The order's first answer ended as `end`: looks and goes on until it is over. */
  async function follow(t: Turn, o: OrderRun, end: Ending): Promise<void> {
    for (let looks = 1; end.kind === "look"; looks++) {
      await o.rest();
      if (o.failed() || o.closing()) break;
      if (looks > LOOKS_MAX) return o.finish({ code: "too-long" });
      const screen = o.takeScreen() ?? (await d.steps.look());
      if (o.closing()) break;
      if (!screen) return o.finish({ code: "no-screen" });
      end = await ask(t, againPrompt(t.text, screen, o.done()));
    }
    if (o.closing()) return o.ended;
    if (end.kind === "say" && !(await speak(t, end.text!))) return o.finish({ code: "unsaid", said: end.text! });
    // An order that began is his: what is left of it can't be held back any more.
    await o.finish(end.kind === "pass" || end.kind === "hold" ? { code: "manager" } : end.kind === "failed" ? { code: "broke-off" } : null);
  }

  async function speak(t: Turn, text: string): Promise<boolean> {
    const heard = await d.say(t.managerId, text, t.goAt!).catch((err) => (d.log(`quick turns: say for ${t.managerId}: ${errorText(err)}`), false));
    // Nobody takes the answer any more: without this the manager would answer him a second time.
    if (heard && (t.dead || t.order?.wasCut())) alert(t.managerId, saidNote(text));
    return heard;
  }

  function step(t: Turn, line: string): void {
    const first = !t.order;
    const o = (t.order ??= begin(t));
    o.add(line);
    if (first) d.after(REFUSED_MS, () => settle(t, o));
    void o.rest().then(async () => {
      if (o.failed() && !o.moved()) {
        if (!o.closing()) d.session.interrupt();
        await o.finish(null); // so that go can still answer pass
      }
      settle(t, o);
    });
  }

  function begin(t: Turn): OrderRun {
    t.offDeadline();
    const said = { page: t.page, turn: t.turn, at: new Date(t.goAt!).toISOString(), words: t.text };
    const o = createOrderRun({
      q: d.steps.order(), words: t.text, mac: d.mac, after: d.after,
      alert: (text) => alert(t.managerId, text),
      past: {
        keep: (how) => d.past.keep(t.managerId, { ...said, mac: d.mac(), ...how }),
        drop: () => d.past.drop(t.managerId, t.page, t.turn),
        // Kept already or kept later: both get his final words.
        reword: (words) => d.past.reword(t.managerId, t.page, t.turn, (said.words = words)),
      },
      onOver(screen) {
        ahead.moved(screen);
        running = null;
      },
    });
    running = o;
    orders.set(t.key, o);
    return o;
  }

  function alert(managerId: string, text: string): void {
    try {
      for (const piece of alertPieces(text)) d.alert(managerId, piece);
    } catch (err) {
      d.log(`quick turns: alert for ${managerId}: ${errorText(err)}`);
    }
  }

  async function go(call: QuickCall, key: string, known: boolean, gone?: AbortSignal): Promise<QuickOut> {
    let t = newest?.key === key ? newest : null;
    if (!t && known) return replaced.has(key) ? busyPass() : pass(); // an older turn
    if (!t || (t.goAt === null && !t.dead && call.text && wordsOf(call.text) !== wordsOf(t.text))) {
      if (!call.text) return pass();
      t = open(call, key);
    }
    release(t);
    const got = await t.answer.promise;
    if ("kind" in got) return got;
    return !gone?.aborted && got.waive() ? pass() : got.view(gone);
  }

  /** `turn` in the call may be newer than the order: he says stop to what moves. */
  async function halt(): Promise<QuickOut> {
    const o = running;
    kill(newest);
    if (!o) return pass();
    d.session.interrupt();
    await o.cancel(true);
    // Not `view`: the page doesn't read this answer, so an ending with a note still waits for "more" or the alert.
    return { kind: "steps", mac: d.mac(), ...o.steps(), more: false };
  }

  /** The page gave up on this turn: what began for it ends, and no other turn's order is touched. */
  async function leave(call: QuickCall, key: string): Promise<QuickOut> {
    if (newest?.key === key) {
      if (newest.said) alert(newest.managerId, saidNote(newest.said));
      newest.said = undefined;
      kill(newest);
    }
    const o = orders.get(key);
    if (o && o === running) d.session.interrupt();
    if (o) await o.leave();
    else d.past.drop(call.managerId, call.page, call.turn); // forgotten at rest, perhaps after it was kept
    return pass();
  }

  async function rest(): Promise<void> {
    kill(newest);
    newest = null;
    ahead.forget();
    highest.clear();
    lost.clear();
    replaced.clear();
    for (const o of orders.values()) o.untold();
    orders.clear();
    await d.session.stop();
  }

  function touch(): void {
    offIdle();
    offIdle = d.after(IDLE_MS, () => {
      if (running) return touch();
      void rest().catch((err) => d.log(`quick turns: stopping the idle session: ${errorText(err)}`));
    });
  }

  return {
    async handle(call, gone) {
      touch();
      const talk = `${call.page} ${call.managerId}`, key = `${talk} ${call.turn}`;
      if (call.do === "stop") return halt();
      if (call.do === "more") {
        const o = orders.get(key);
        if (o) return o.more(gone);
        lost.add(key);
        return { ...pass(), note: LOST_NOTE };
      }
      if (call.do === "words") {
        const o = orders.get(key);
        if (o) o.reword(call.text!);
        else d.past.reword(call.managerId, call.page, call.turn, call.text!); // forgotten at rest
        return pass();
      }
      if (call.do === "start") {
        if (call.turn === 0) highest.delete(talk); // a new conversation on the same page counts from the start
        d.session.start();
        ahead.begin(call.managerId, !running);
        return pass();
      }
      if (call.do === "told" || call.do === "untold") {
        if (lost.delete(key) && call.do === "untold") alert(call.managerId, LOST_NOTE);
        const o = orders.get(key);
        if (o) o[call.do]();
        else if (call.do === "told") d.past.drop(call.managerId, call.page, call.turn); // forgotten at rest
        return pass();
      }
      const known = call.turn <= (highest.get(talk) ?? 0);
      if (!known) highest.set(talk, call.turn);
      if (call.do === "leave") return leave(call, key);
      if (call.do === "go") return go(call, key, known, gone);
      if (call.do === "hint" && !known && call.text) open(call, key);
      if (call.do === "drop" && newest?.key === key) kill(newest);
      return pass();
    },
    open: (managerId) => [...orders].some(([key, o]) => key.split(" ")[1] === managerId && o.open()),
    async stop() {
      offIdle();
      await running?.cancel(false, { code: "closing" });
      await rest();
    },
  };
}
