import type { QuickCall, QuickOut } from "../voice/quick.types.ts";
import { quickPrompt, quickReader, type QuickFacts, type QuickPart } from "../voice/quick.words.ts";
import { errorText } from "./desktop.deps.ts";
import { createQuickAhead } from "./quick.ahead.ts";
import { type Ending, followOrder } from "./quick.follow.ts";
import { type Closed, type QuickModeStore, saysDone } from "./quick.mode.ts";
import { LOST_NOTE, saidNote, waitingText } from "./quick.notes.ts";
import { alertPieces, createOrderRun, type OrderRun, type Turn } from "./quick.order.ts";
import type { QuickPastStore } from "./quick.past.ts";
import type { QuickSession } from "./quick.session.ts";
import type { createQuickSteps } from "./quick.steps.ts";

// Early spoken words become a sentence, steps on this Mac, or "the manager does it" (T-2373). Nothing moves or speaks before go, and
// an order that moved anything never comes back as a plain pass: the manager would do it twice. No words, steps or screens in the log.
// Typed words (T-2674) go the same way, but nothing is spoken, and they work behind the page he types in.

export interface QuickTurnsDeps {
  /** `up`: a child is there already. */
  session: QuickSession & { up?(): boolean };
  /** Whether the machine has room for a child that no spoken words ask for; asked only when none is there. Left out: it has. */
  room?(): boolean;
  /** Whether "answer at once" would speak; `ready` starts a child only for that. Left out: it would. */
  speaks?(): boolean;
  steps: ReturnType<typeof createQuickSteps>;
  facts(managerId: string): Promise<QuickFacts | null>;
  /** False: he did not hear it. */
  say(managerId: string, text: string, ownerAt: number): Promise<boolean>;
  /** A line the manager reads with its next turn. */
  alert(managerId: string, text: string): void;
  past: Pick<QuickPastStore, "keep" | "drop" | "reword">;
  mode: QuickModeStore;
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
/** How long the helper may take to say whether it has its permissions. */
const CLOSED_MAX_MS = 1_000;
const TELLS_MODE: ReadonlySet<QuickCall["do"]> = new Set(["go", "more", "on", "off"]);
/** The longest answer `name` hands on. */
const NAME_MAX = 300;
/** A message is settled by a turn with its words this long after it spoke or moved the Mac, and by any turn of its manager this long. */
const SAME_WORDS_MS = 60_000, JUST_NOW_MS = 5_000;

const talkOf = (call: QuickCall): string => `${call.page} ${call.managerId}`;

/** A late full stop is not a new word. */
const wordsOf = (text: string) => text.toLowerCase().replace(/[.,!?…;:]+(?=\s|$)/gu, "").replace(/\s+/g, " ").trim();

export interface QuickTurns {
  /** `gone`: the page's request; when it is aborted nobody reads the answer. */
  handle(call: QuickCall, gone?: AbortSignal): Promise<QuickOut>;
  open(managerId: string): boolean;
  /** The second job of the same child ("answer at once", T-2801): its whole answer, or null. A question or an order of a
   *  Conversation always goes first: this one is not asked then, or given up. */
  name(managerId: string, prompt: string, ms: number): Promise<string | null>;
  /** True: a quick turn of this manager already spoke or moved the Mac for these words. Waits for one that is not decided yet. */
  settled(managerId: string, text: string): Promise<boolean>;
  stop(): Promise<void>;
}

export function createQuickTurns(d: QuickTurnsDeps): QuickTurns {
  const ahead = createQuickAhead(d);
  let newest: Turn | null = null;
  /** The one order that may hold the Mac. */
  let running: OrderRun | null = null;
  /** The manager it was given to. */
  let runsFor = "";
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
  /** The question of `name`. While it is set the session's question is this one, never a Conversation's: every interrupt checks it. */
  let naming: { end(answer: string | null): void } | null = null;
  /** Questions of a Conversation in the session. */
  let asking = 0;
  /** The turn that still reads what its question needs. */
  let reading: Turn | null = null;
  let stopped = false;
  /** Released turns that neither acted nor passed yet. */
  const undecided = new Map<Turn, PromiseWithResolvers<void>>();
  /** Turns whose sentence is being said: that decides them, also when they died meanwhile. */
  const speaking = new Set<Turn>();
  /** What spoke or moved the Mac lately, by the turn's key. */
  const acted = new Map<string, { managerId: string; words: string; at: number }>();

  /** Gives up the question of `name`, for one that goes first. */
  function unname(): void {
    const was = naming;
    if (!was) return;
    was.end(null);
    d.session.interrupt();
  }

  function decide(t: Turn): void {
    if (speaking.has(t)) return;
    undecided.get(t)?.resolve();
    undecided.delete(t);
  }

  function act(t: Turn): void {
    acted.set(t.key, { managerId: t.managerId, words: wordsOf(t.text), at: d.now() });
    decide(t);
  }

  const pass = (): QuickOut => ({ kind: "pass", mac: d.mac() });
  const latePass = (): QuickOut => ({ ...pass(), late: true });
  const busyPass = (): QuickOut => ({ ...pass(), busy: true });
  function settle(t: Turn, out: QuickOut | OrderRun): void {
    t.offDeadline();
    t.answer.resolve(out);
    if ("kind" in out) decide(t); // an order is decided by what it moves, or by its end
  }

  /** A turn whose steps have begun is not undone by this. */
  function kill(t: Turn | null, out = pass()): void {
    if (!t || t.dead || t.order) return;
    t.dead = true;
    if (!running && !naming) d.session.interrupt(); // else the question in the session is the running order's, or that of `name`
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
    unname(); // now, so that the child is free by the time the facts are read
    replace(newest);
    replaced.delete(key); // asked again with other words
    const t: Turn = {
      key, managerId: call.managerId, page: call.page, turn: call.turn, text: call.text ?? "", typed: call.typed, goAt: null, dead: false, held: [], order: null,
      opened: Promise.withResolvers(), answer: Promise.withResolvers(), offDeadline: () => {},
    };
    newest = reading = t;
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

  /** `at`: when its go came. */
  function release(t: Turn, at: number): void {
    if (t.goAt !== null || t.dead) return;
    t.goAt = at;
    undecided.set(t, Promise.withResolvers());
    t.offDeadline = d.after(at + GO_MAX_MS - d.now(), () => {
      // It waited for the order before it: the manager is to know why nothing happened.
      if (!t.dead) settle(t, { ...(judged.has(t) ? pass() : running ? busyPass() : latePass()), ...(running ? { note: waitingText(d.mac(), running.words, running.typed) } : {}) });
      kill(t);
    });
    for (const line of t.held) step(t, line);
    // These words wait for an order that has done all it was asked and only waits to hear that it worked.
    if (running?.checking() && !running.trouble()) {
      void running.finish(null, "next-words");
      d.session.interrupt();
    }
    t.opened.resolve();
  }

  /** Asks, and hands out the steps as they are written. */
  async function ask(prompt: string, onStep: (line: string) => void, picture?: string): Promise<Ending> {
    const reader = quickReader();
    let end: Ending = { kind: "end" };
    const take = (parts: QuickPart[]) => {
      for (const p of parts) {
        if (p.kind === "step") onStep(p.line);
        else end = p;
      }
    };
    unname();
    asking++;
    const how = await d.session.ask(prompt, (chunk) => take(reader.push(chunk)), picture).finally(() => asking--);
    if (how !== "done") return { kind: "failed" };
    take(reader.end());
    return end;
  }

  async function run(t: Turn, otherMs?: number): Promise<void> {
    while (running) await running.ended;
    if (t.dead) return;
    const app = t.typed ? (d.mode.works(t.managerId)?.app ?? null) : null;
    const [facts, seen] = await (t.typed ? ahead.readTyped(t.managerId, app) : ahead.read(t.managerId));
    if (seen === "gone") d.mode.gone(t.managerId, app!);
    if (t.dead) return;
    const works = d.mode.works(t.managerId), screen = seen === "gone" ? null : seen;
    t.more = { ...(t.typed ? { typed: true } : {}), ...(works ? { works } : {}) };
    t.window = screen?.window ?? null;
    if (reading === t) reading = null; // from here on the question itself counts
    const end = await ask(quickPrompt(facts, screen, t.text, otherMs, t.more), (line) => {
      if (t.dead) return;
      if (t.goAt === null) t.held.push(line);
      else step(t, line);
    });
    // A hold is left out: replaced before its go, the turn must not come out as a pass.
    if (end.kind !== "failed" && end.kind !== "hold") judged.add(t);
    // Not one clean answer, and nothing has moved yet: the manager gets it whole, or on hold nobody does.
    if (!t.order && (end.kind === "pass" || end.kind === "hold" || end.kind === "failed")) t.held = [];
    await t.opened.promise;
    if (t.order) return follow(t, t.order, end);
    if (t.dead) return;
    if (end.kind === "hold" && !t.typed) return settle(t, { kind: "hold", mac: d.mac() });
    if (end.kind === "failed") return settle(t, latePass());
    // An idle manager answers better himself; so does any manager to typed words.
    const said = end.kind === "say" && !t.typed && !!facts && facts.busy !== null && d.now() - t.goAt! <= SPEAK_BY_MS && (await speak(t, end.text!));
    // A turn that died while speaking was told by `speak` already.
    if (said && !t.dead) t.said = end.text;
    // Words judged without the window they are about say nothing about the mode.
    if (!said && !t.dead && (app === null || screen)) d.mode.passed(t.managerId);
    settle(t, said ? { kind: "say", line: end.text!, mac: d.mac(), note: saidNote(end.text!) } : pass());
  }

  /** The order's first answer ended as `end`: goes on until it is over. */
  const follow = (t: Turn, o: OrderRun, end: Ending): Promise<void> =>
    followOrder({
      async ask(prompt, picture) {
        const steps: string[] = [];
        return { end: await ask(prompt, (line) => void steps.push(line), picture), steps };
      },
      speak: (text) => speak(t, text),
      gone: (app) => d.mode.gone(t.managerId, app),
      wanted: () => newest !== null && newest !== t && !newest.dead && newest.goAt !== null,
    }, t, o, end);

  async function speak(t: Turn, text: string): Promise<boolean> {
    speaking.add(t);
    const heard = await d.say(t.managerId, text, t.goAt!).catch((err) => (d.log(`quick turns: say for ${t.managerId}: ${errorText(err)}`), false));
    speaking.delete(t);
    if (heard) act(t);
    else if (!t.order || t.order !== running) decide(t); // an order that still runs may yet move something
    // Nobody takes the answer any more: without this the manager would answer him a second time.
    if (heard && (t.dead || t.order?.wasCut())) alert(t.managerId, saidNote(text));
    return heard;
  }

  function step(t: Turn, line: string): void {
    const first = !t.order;
    const o = (t.order ??= begin(t));
    o.add(line);
    if (first) d.after(REFUSED_MS, () => settle(t, o));
    if (o.holds()) return; // the next line, a look or the end sends it
    void o.rest().then(async () => {
      if (o.failed() && !o.moved()) {
        if (!o.closing()) d.session.interrupt();
        await o.finish(null); // so that go can still answer pass
      }
      settle(t, o);
    });
  }

  /** His words as his chat keeps them. */
  const saidBy = (t: Pick<Turn, "page" | "turn" | "text" | "typed">, at: number) =>
    ({ page: t.page, turn: t.turn, at: new Date(at).toISOString(), words: t.text, ...(t.typed ? { typed: t.typed } : {}) });

  function begin(t: Turn): OrderRun {
    unname(); // the look after its steps asks the child
    t.offDeadline();
    const said = saidBy(t, t.goAt!);
    const app = (t.typed && t.more?.works?.app) || undefined;
    let ends = d.mode.ends();
    const appNow = () => d.mode.works(t.managerId)?.app ?? undefined;
    /** Held from the end on: a later order may move the mode before this one is kept. */
    let endedIn: { app?: string } | null = null;
    const o = createOrderRun({
      q: d.steps.order({ typed: t.typed, behind: app, window: t.window, words: () => said.words }), words: t.text, typed: t.typed, mac: d.mac, after: d.after,
      onRound(r) {
        if (r.did.length + r.unsure.length) act(t);
        // An order from before he ended the mode does not bring it back.
        if (ends !== d.mode.ends()) return;
        if (r.gone) d.mode.gone(t.managerId, r.gone);
        ends = d.mode.ends(); // its own steps after that do: they opened the program again
        if (r.did.length + r.unsure.length) d.mode.use(t.managerId, r.app ?? null, [...r.did, ...r.unsure]);
      },
      alert: (text) => alert(t.managerId, text),
      past: {
        keep(how) {
          const app = endedIn ? endedIn.app : appNow();
          d.past.keep(t.managerId, { ...said, mac: d.mac(), ...(app ? { app } : {}), ...how });
        },
        drop: () => d.past.drop(t.managerId, t.page, t.turn),
        // Kept already or kept later: both get his final words.
        reword: (words) => d.past.reword(t.managerId, t.page, t.turn, (said.words = words)),
      },
      onOver(screen) {
        endedIn = { app: appNow() };
        ahead.moved(screen);
        running = null;
        decide(t);
      },
    });
    running = o;
    runsFor = t.managerId;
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

  /** Why nothing can be done on this Mac at all; "permission", not sure, as well when that can't be told in time. */
  function closed(): Promise<Closed | null> {
    return new Promise((resolve) => {
      const off = d.after(CLOSED_MAX_MS, () => resolve({ why: "permission", sure: false }));
      const tell = (no: Closed | null) => (off(), resolve(no));
      d.mode.closed().then(tell, (err) => (d.log(`quick turns: the state of the Mac: ${errorText(err)}`), tell({ why: "helper", sure: false })));
    });
  }

  /** He says that he is done with the program: no model and no manager is asked. */
  async function done(call: QuickCall, key: string, text: string): Promise<QuickOut> {
    if (newest?.key === key) kill(newest);
    else replace(newest);
    d.mode.endedByHim(call.managerId);
    if (running && runsFor === call.managerId) await halt();
    d.past.keep(call.managerId, { ...saidBy({ ...call, text }, d.now()), mac: d.mac(), end: "done", did: [], unsure: [] });
    return { kind: "steps", mac: d.mac(), did: [], more: false };
  }

  async function turnOn(call: QuickCall): Promise<QuickOut> {
    const no = await closed();
    if (no) {
      d.mode.end(call.managerId);
      return { ...pass(), why: no.why };
    }
    const front = call.app !== undefined || running ? null : await ahead.front();
    d.mode.use(call.managerId, call.app ?? (front && !front.browser ? (front.app ?? null) : null));
    return pass();
  }

  async function go(call: QuickCall, key: string, known: boolean, gone?: AbortSignal): Promise<QuickOut> {
    const at = d.now(), last = highest.get(talkOf(call));
    const text = call.text ?? (newest?.key === key ? newest.text : "");
    if ((!known || newest?.key === key) && saysDone(text) && d.mode.works(call.managerId)) return done(call, key, text);
    if (call.typed) {
      const no = await closed();
      if (no?.sure) d.mode.end(call.managerId);
      // His page may have given up while the Mac was asked, or a newer turn come.
      if (no || gone?.aborted || highest.get(talkOf(call)) !== last) return pass();
    }
    let t = newest?.key === key ? newest : null;
    if (!t && known) return replaced.has(key) ? busyPass() : pass(); // an older turn
    if (!t || (t.goAt === null && !t.dead && call.text && wordsOf(call.text) !== wordsOf(t.text))) {
      if (!call.text) return pass();
      t = open(call, key);
    }
    release(t, at);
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
    acted.clear();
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

  async function answer(call: QuickCall, gone?: AbortSignal): Promise<QuickOut> {
    const talk = talkOf(call), key = `${talk} ${call.turn}`;
    if (call.do === "stop") return halt();
    if (call.do === "on") return turnOn(call);
    if (call.do === "off") return (d.mode.endedByHim(call.managerId), pass());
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
    if (call.do === "ready") {
      if ((d.speaks?.() ?? true) && mayStart()) d.session.start();
      return pass();
    }
    if (call.do === "start") {
      unname(); // his question comes next
      if (call.turn === 0) highest.delete(talk); // a new conversation on the same page counts from the start
      d.session.start();
      ahead.begin(call.managerId, !running && !call.typed);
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
  }

  /** For what is no Conversation: a child is there, or the machine has room for one. */
  const mayStart = (): boolean => !stopped && (d.session.up?.() || (d.room?.() ?? true));

  async function name(managerId: string, prompt: string, ms: number): Promise<string | null> {
    if (running || asking || (reading && !reading.dead) || !mayStart()) return null;
    unname(); // an older one
    touch();
    const answer = Promise.withResolvers<string | null>();
    const mine = { end: (text: string | null): void => {
      off();
      if (naming === mine) naming = null;
      answer.resolve(text);
    } };
    naming = mine;
    const off = d.after(ms, unname); // `end` takes it back, so it is this question's or none
    let text = "";
    d.session.ask(prompt, (chunk) => void (text += chunk), undefined, "answer_at_once").then(
      (how) => mine.end(how === "done" ? [...text.trim()].slice(0, NAME_MAX).join("") || null : null),
      (err) => (d.log(`quick turns: a name for ${managerId}: ${errorText(err)}`), mine.end(null)),
    );
    return answer.promise;
  }

  async function settled(managerId: string, text: string): Promise<boolean> {
    await Promise.all([...undecided].map(([t, over]) => t.managerId === managerId && over.promise));
    const now = d.now(), all = ` ${wordsOf(text)} `;
    for (const [key, a] of acted) if (now - a.at > SAME_WORDS_MS) acted.delete(key);
    return [...acted.values()].some((a) => a.managerId === managerId && (now - a.at <= JUST_NOW_MS || (a.words !== "" && all.includes(` ${a.words} `))));
  }

  return {
    name,
    settled,
    async handle(call, gone) {
      touch();
      const out = await answer(call, gone);
      return TELLS_MODE.has(call.do) ? { ...out, mode: d.mode.of(call.managerId) } : out;
    },
    open: (managerId) => [...orders].some(([key, o]) => key.split(" ")[1] === managerId && o.open()),
    async stop() {
      stopped = true;
      offIdle();
      await running?.cancel(false, { code: "closing" });
      await rest();
    },
  };
}
