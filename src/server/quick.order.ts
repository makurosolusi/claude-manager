import type { QuickOut, QuickPast, QuickWhy } from "../voice/quick.types.ts";
import type { QuickMore } from "../voice/quick.words.ts";
import { CUT_OFF, doneList, type Halt, type OrderFacts, orderText, unfinishedText } from "./quick.notes.ts";
import type { QuickOrder, QuickRound, SeenScreen } from "./quick.steps.ts";

// The steps of one quick order from the first to the end: what was done, what the page is told, and who learns how it ended.
// The ending is told once: as a note through the page, or as an alert. A note is owed until the page says it went out.

const MORE_MAX_MS = 20_000, UNFETCHED_MS = 30_000;
/** A page that has the note says within this whether it went out with his words. */
const UNTOLD_MS = 2 * 60_000;
/** The reasons that are about one thing on the screen, so the page may name it. */
const ABOUT_A_THING = new Set<QuickOut["why"]>(["not-found", "ambiguous", "covered", "disabled"]);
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
  const counted = () => did.length + unsure.length + left.length;
  /** The step under way; undefined between steps. */
  const lineNow = () => sent[counted()];
  const state = () => JSON.stringify([over, did.length + unsure.length, lineNow()]);
  const sentence = () => (said === undefined ? {} : { said });
  const poke = (): void => { for (const wake of [...waiters]) wake(); };
  const facts = (): OrderFacts => ({ mac: d.mac(), words: d.words, typed: d.typed, did, unsure, left, why, who, halt });

  function absorb(r: QuickRound): void {
    if (seen.has(r)) return;
    seen.add(r);
    did.push(...r.did);
    unsure.push(...r.unsure);
    left.push(...r.left);
    why ??= r.why;
    who ??= r.who;
    failed ??= r.failed;
    if (r.did.length + r.unsure.length) screen = r.screen;
    d.onRound(r);
    poke();
  }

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

  /** Once. `because`: why it ends although no step failed; null when he got all he asked for. */
  function finish(because: Halt | null): Promise<void> {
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
      } else if (!why && !halt && !left.length) {
        d.alert(orderText(facts(), "carried out, nothing more to do"));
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
    const code = halt && (!why || why === "cancelled") ? halt.code : why;
    const about = ABOUT_A_THING.has(code ?? undefined) && failed && !/^type(\s|$)/.test(failed) ? failed : undefined;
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
    failed: () => why !== null,
    moved,
    done: () => doneList({ did, unsure }),
    words: d.words,
    typed: d.typed,
    /** Its closing sentence, heard or to be read. */
    say: (text: string): void => { said = text; },
    holds: d.q.holds,
    behind: d.q.behind,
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
    /** Waits for what is on its way. `over`: nothing follows before a look. */
    async rest(over = false): Promise<void> {
      absorb(await d.q.rest(over));
    },
    /** The screen after the last steps; once, the next one must be newer. */
    takeScreen(): SeenScreen | null {
      const got = screen;
      screen = null;
      return got;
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
