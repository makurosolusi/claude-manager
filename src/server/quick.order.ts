import type { Shown } from "../desktop/desktop.types.ts";
import type { QuickOut, QuickPast, QuickWhy } from "../voice/quick.types.ts";
import type { QuickMore, QuickTrouble } from "../voice/quick.words.ts";
import { endsOrder } from "./quick.lines.ts";
import { CUT_OFF, doneList, type Halt, type OrderFacts, orderText, sentText, unfinishedText, type Unseen, whyText } from "./quick.notes.ts";
import type { QuickOrder, QuickRound, QuickSight, SeenScreen } from "./quick.steps.ts";

// The steps of one quick order from the first to the end: what was done, what the page is told, and who learns how it ended.
// The ending is told once: as a note through the page, or as an alert. A note is owed until the page says it went out.

const MORE_MAX_MS = 20_000, UNFETCHED_MS = 30_000;
/** A page that has the note says within this whether it went out with his words. */
const UNTOLD_MS = 2 * 60_000;
/** The reasons that are about one thing on the screen, so the page may name it. */
const ABOUT_A_THING = new Set<QuickOut["why"]>(["not-found", "ambiguous", "covered", "disabled"]);
/** A step that failed so often for one reason is not sent again. */
const FAILS_MAX = 2;
/** An alert holds 240 characters; what is longer goes in pieces. */
const ALERT_MAX = 240;

export function alertPieces(text: string): string[] {
  const all = [...text];
  return Array.from({ length: Math.ceil(all.length / ALERT_MAX) }, (_, i) => all.slice(i * ALERT_MAX, (i + 1) * ALERT_MAX).join(""));
}

export interface OrderRunDeps {
  q: QuickOrder;
  words: string;
  typed?: true;
  mac(): string;
  after(ms: number, fn: () => void): () => void;
  alert(text: string): void;
  /** The order in his chat later: kept only while no message with his words told of it. */
  past: { keep(how: Pick<QuickPast, "end" | "did" | "unsure" | "why" | "who" | "about" | "said">): void; drop(): void; reword(words: string): void };
  /** Each round once, before anyone is told of it. */
  onRound(round: QuickRound): void;
  /** Once, when nothing of it moves any more. */
  onOver(screen: SeenScreen | null): void;
}
export type OrderRun = ReturnType<typeof createOrderRun>;

/** One turn of a conversation, from its first words to the order they may become (quick.turns.ts). */
export interface Turn {
  key: string;
  managerId: string;
  page: string;
  turn: number;
  text: string;
  /** He typed the words. */
  typed?: true;
  /** What the prompts say beside his words. */
  more?: QuickMore;
  /** The window in the question, null for none: its first steps are for that one. */
  window?: Shown | null;
  goAt: number | null;
  dead: boolean;
  /** Steps written before go. */
  held: string[];
  order: OrderRun | null;
  /** The sentence go was answered with: the manager is told if the page never got it. */
  said?: string;
  /** Settles with go, or when the turn died before it. */
  opened: PromiseWithResolvers<void>;
  /** An order: `view` it when the answer goes out. */
  answer: PromiseWithResolvers<QuickOut | OrderRun>;
  offDeadline: () => void;
}

export function createOrderRun(d: OrderRunDeps) {
  const sent: string[] = [], did: string[] = [], unsure: string[] = [], left: string[] = [];
  /** The same round goes to all who wait for it. */
  const seen = new Set<QuickRound>();
  const waiters = new Set<() => void>();
  const ended = Promise.withResolvers<void>();
  let why: QuickWhy | null = null, who: string | null = null, halt: Halt | null = null, failed: string | null = null;
  /** What the last answer could not do. The next answer finds another way, or the order ends with it. */
  let trouble: { why: QuickWhy; step: string; because?: string; begun?: true } | null = null;
  const fails: { why: QuickWhy; step: string; times: number }[] = [];
  /** Lines of earlier answers that were not done, and need not be any more. */
  let skipped = 0;
  /** All steps he needs are sent, and only the look and the question about it are under way. */
  let checking = false;
  let screen: SeenScreen | null = null;
  /** The closing sentence. */
  let said: string | undefined;
  let stopped = false, over = false, cut = false;
  let finishing: Promise<void> | null = null;
  /** Set at the end when the manager must go on with it; gone once the page or an alert told it. */
  let note: string | null = null;
  /** His words are in a message to the manager: the chat shows them there. */
  let inMessage = false;
  let offUntold = () => {};
  /** What the page saw last. */
  let shown = "";

  const moved = () => did.length + unsure.length > 0;
  const counted = () => did.length + unsure.length + left.length + skipped;
  /** The step under way; undefined between steps. */
  const lineNow = () => sent[counted()];
  const state = () => JSON.stringify([over, did.length + unsure.length, lineNow()]);
  const sentence = () => (said === undefined ? {} : { said });
  const poke = (): void => { for (const wake of [...waiters]) wake(); };
  /** The reason the manager is given: what the last answer could not do says more than that the rest is his. */
  const cause = (): QuickWhy | null => why ?? (halt && halt.code !== "manager" ? null : (trouble?.why ?? null));
  const facts = (): OrderFacts => ({ mac: d.mac(), words: d.words, typed: d.typed, did, unsure, left, why: cause(), who, halt });

  function absorb(r: QuickRound): void {
    if (seen.has(r)) return;
    seen.add(r);
    did.push(...r.did);
    unsure.push(...r.unsure);
    left.push(...r.left);
    if (r.why && !endsOrder(r.why)) stumble(r.why, r);
    else if (r.why) {
      why ??= r.why;
      who ??= r.who;
      failed ??= r.failed;
    }
    if (r.did.length + r.unsure.length) screen = r.screen;
    d.onRound(r);
    poke();
  }

  /** Several rounds of one answer tell of the same failed step: it counts once. */
  function stumble(reason: QuickWhy, r: QuickRound): void {
    if (trouble) return;
    const step = r.failed ?? r.left[0] ?? "the last step";
    trouble = { why: reason, step, because: r.because, begun: r.begun };
    const before = fails.find((f) => f.why === reason && f.step === step);
    if (before) before.times++;
    else fails.push({ why: reason, step, times: 1 });
  }

  /** What failed before is settled: another answer stands for it, or the screen shows what he wanted. */
  function settled(): void {
    skipped += left.length;
    left.length = 0;
    trouble = null;
    checking = false;
  }

  /** A long step comes back cut. */
  const isLine = (step: string, line: string): boolean => step === line || (step.endsWith("…") && line.startsWith(step.slice(0, -1)));
  const wornOut = (line: string): boolean => fails.some((f) => f.times >= FAILS_MAX && isLine(f.step, line.trim()));

  function forget(): void {
    offUntold();
    note = null;
  }

  function wordsWent(): void {
    inMessage = true;
    forget();
    d.past.drop();
  }

  function keep(end: QuickPast["end"], because: Pick<QuickPast, "why" | "who" | "about"> = {}): void {
    if (!inMessage) d.past.keep({ end, did: [...did], unsure: [...unsure], ...because, ...sentence() });
  }

  /** The page can't, or did not say in time: whatever is still owed goes as an alert. */
  function untold(): void {
    const owed = note;
    forget();
    if (!owed) return;
    d.alert(owed);
    keep("handed", reason());
  }

  /** Of a turn the page left, only what moved is news. */
  const alertCut = (): void => { if (moved()) d.alert(orderText(facts(), CUT_OFF)); };

  /** Once. `because`: why it ends although no step failed; null when he got all he asked for.
   *  `unseen`: then nobody saw it, which the manager is told. */
  function finish(because: Halt | null, unseen: Unseen | null = null): Promise<void> {
    return (finishing ??= (async () => {
      halt = because;
      absorb(await d.q.end());
      // Lines written after a step failed were never taken.
      left.push(...sent.slice(counted()));
      over = true;
      if (cut) alertCut();
      else if (stopped) {
        d.alert(orderText(facts(), "he stopped it"));
        keep("stopped");
      } else if (!cause() && !halt && !left.length) {
        d.alert(orderText(facts(), sentText(unseen)));
        keep("done");
      } else {
        note = unfinishedText(facts());
        offUntold = d.after(UNFETCHED_MS, untold);
      }
      d.onOver(screen);
      ended.resolve();
      poke();
    })());
  }

  /** The steps as written: the page words what is not sure. */
  const steps = () => ({ did: [...did], ...(unsure.length ? { unsure: [...unsure] } : {}) });

  function reason(): Pick<QuickOut, "why" | "who" | "about"> {
    const from = cause(), step = why ? failed : (trouble?.step ?? null);
    const code = halt && (!from || from === "cancelled") ? halt.code : from;
    const about = ABOUT_A_THING.has(code ?? undefined) && step && !/^type(\s|$)/.test(step) ? step : undefined;
    return { ...(code ? { why: code } : {}), ...(code === "busy" && who ? { who } : {}), ...(about ? { about } : {}) };
  }

  function view(gone?: AbortSignal): QuickOut {
    const at = { mac: d.mac(), ...steps() };
    // Nobody reads this answer: the ending stays for the alert.
    if (gone?.aborted) return { kind: "steps", ...at, more: true };
    shown = state();
    const line = lineNow();
    if (!over) return { kind: "steps", ...at, ...(line ? { line } : {}), more: true };
    if (note) {
      offUntold();
      offUntold = d.after(UNTOLD_MS, untold);
    }
    return note ? { kind: moved() ? "steps" : "pass", ...at, ...reason(), more: false, note, ...sentence() } : { kind: "steps", ...at, more: false, ...sentence() };
  }

  return {
    ended: ended.promise,
    /** It ends or has ended: nothing more is taken. */
    closing: () => finishing !== null,
    /** A step ended the order: no other way may be tried. */
    failed: () => why !== null,
    /** A step of the last answer could not be done, for the session: `why` may hold text of the screen. */
    trouble: (): QuickTrouble | null => trouble && { step: trouble.step, why: trouble.because || whyText(trouble.why), begun: trouble.begun },
    /** It waits only to hear whether the screen is right. */
    checking: () => checking,
    /** The screen shows what he wanted. */
    confirm: settled,
    moved,
    done: () => doneList({ did, unsure }),
    words: d.words,
    typed: d.typed,
    /** Its closing sentence, heard or to be read. */
    say: (text: string): void => { said = text; },
    holds: d.q.holds,
    reword: d.past.reword,
    /** It still runs, or its note is owed: what his chat lists may still change. */
    open: () => !over || note !== null,
    steps,
    finish,
    /** The note went out with his words. */
    told: wordsWent,
    untold,
    view,
    wasCut: () => cut,

    /** The page waits no longer and his words go to the manager: what is under way ends. */
    async leave(): Promise<void> {
      if (over) {
        if (note) alertCut();
        return wordsWent();
      }
      wordsWent();
      cut = true;
      void d.q.cancel();
      await finish(null);
    },

    add(line: string): void {
      if (finishing) return;
      sent.push(line);
      d.q.add(line);
      poke();
    },
    /** The steps of an answer that knows what failed before. False: one of them failed too often already, and none is sent. */
    goOn(lines: string[]): boolean {
      if (finishing) return true;
      if (lines.some(wornOut)) return false;
      settled();
      sent.push(...lines);
      d.q.add(lines.join("\n"));
      poke();
      return true;
    },
    /** Waits for what is on its way. `over`: nothing follows before a look. */
    async rest(over = false): Promise<void> {
      absorb(await d.q.rest(over));
    },
    /** The screen after the last steps, for the session. `last`: the answer asked for no look, so its steps were all of the order. */
    async look(last: boolean): Promise<QuickSight | null> {
      checking = last;
      const sight = await d.q.look();
      // Never the picture: this is what the next words are read with.
      screen = sight && !sight.blind ? sight.screen : null;
      return sight;
    },
    /** `byHim`: he said stop or pressed it; else `because` says why. */
    async cancel(byHim: boolean, because: Halt | null = null): Promise<void> {
      void d.q.cancel();
      const end = finish(because);
      // It may have been ending already, waiting for its last steps.
      if (!over) [stopped, halt] = [byHim, because ?? halt];
      await end;
    },
    /** Ended with nothing moved: the caller answers as if nobody had tried, and no ending is told. */
    waive(): boolean {
      if (!over || stopped || moved()) return false;
      wordsWent();
      return true;
    },
    /** Answers when there is news, after 20 s at the latest. */
    async more(gone?: AbortSignal): Promise<QuickOut> {
      if (!over && state() === shown && !gone?.aborted) {
        await new Promise<void>((resolve) => {
          const done = () => (off(), waiters.delete(wake), gone?.removeEventListener("abort", done), resolve());
          const wake = () => { if (state() !== shown) done(); };
          const off = d.after(MORE_MAX_MS, done);
          waiters.add(wake);
          gone?.addEventListener("abort", done);
        });
      }
      return view(gone);
    },
  };
}
