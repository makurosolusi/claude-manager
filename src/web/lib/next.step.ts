import type { Board, Step } from "../../board/board.types.ts";
import type { NeedItem } from "../../needs/needs.types.ts";
import { currentLang, words } from "../../lang/lang.ts";
import { hashHref } from "./hash.route.ts";
import { sayOf } from "./host.say.ts";
import type { NeedsState } from "./needs.store.ts";
import { needRow, type RowInputs } from "./overview.suggest.ts";
import { stripTaskId } from "./task.title.ts";

// "One best step": the line over the message box (P1, E15). The rules of the "Needs you" list say where an item opens, the board says
// what is left; nothing is asked of a model. A step opens a place or writes words in the box: it never sends, approves or starts anything.

export interface NextStep {
  /** What it is about: waved away, it stays away until this changes. */
  key: string;
  head: string;
  title: string;
  more: number;
  label: string;
  act: { kind: "open"; href: string; /** Shown in its chat, at the question. */ jump?: NeedItem } | { kind: "write"; text: string };
}

export interface StepFacts {
  chat: string;
  needs: Pick<NeedsState, "view" | "fresh">;
  /** "Needs you" stands open beside the chat and says it already. */
  needsShown: boolean;
  /** Something runs here. */
  live: boolean;
  board: Pick<Board, "steps"> | null;
  rows: RowInputs;
}

/** What leaves this computer is only ever his own idea: such a thing is never put in front of him as the next step. */
const LEAVES = /\b(?:push\w*|releas\w*|publish\w*|deploy\w*|rilis\w*|terbit\w*|diterbitkan|menerbitkan)\b/i;
/** Said right over the box already, by their own card or strip. */
const OVER_THE_BOX: ReadonlySet<NeedItem["kind"]> = new Set(["approval", "crash", "budget"]);
const SAY = words(
  {
    head: {
      question: "Waits for your answer:", approval: "Waits for your permission:", finished: "Finished, for you to look at:",
      browser: "Needs you:", crash: "Needs you:", budget: "Needs you:", friend: "Needs you:", tool: "Needs you:", job: "Needs you:", desktop: "Needs you:",
    },
    open: "Open", notDone: "Not finished yet:", goOn: "Go on", unchecked: "Finished, not checked yet:", check: "Check it", next: "Next:",
    goOnText: (ids: string) => `Go on with what is not finished yet: ${ids}.`, checkText: (ids: string) => `Check the work that is finished: ${ids}.`,
    nextText: (id: string) => `Go on with the next task, ${id}.`,
  },
  {
    head: {
      question: "Menunggu jawaban Anda:", approval: "Menunggu izin Anda:", finished: "Selesai, untuk Anda lihat:",
      browser: "Menunggu Anda:", crash: "Menunggu Anda:", budget: "Menunggu Anda:", friend: "Menunggu Anda:", tool: "Menunggu Anda:", job: "Menunggu Anda:", desktop: "Menunggu Anda:",
    },
    open: "Buka", notDone: "Belum selesai:", goOn: "Lanjutkan", unchecked: "Selesai, belum dicek:", check: "Cek", next: "Berikutnya:",
    goOnText: (ids) => `Lanjutkan yang belum selesai: ${ids}.`, checkText: (ids) => `Cek pekerjaan yang sudah selesai: ${ids}.`,
    nextText: (id) => `Lanjutkan ke tugas berikutnya, ${id}.`,
  },
);
/** Titles that are a whole Indonesian sentence about what waits: a head before one would say it twice. */
const SAYS_IT: ReadonlySet<string> = new Set(["tool-waits", "plan-waits", "question-waits"]);
/** Task numbers named in the words for the box. */
const NAMED_MAX = 5;

function needStep(f: StepFacts): NextStep | null {
  if (f.needsShown || !f.needs.fresh || !f.needs.view) return null;
  const own = (i: NeedItem) => i.managerId === f.chat;
  // While this chat works, only a question of its own is worth a look away from it.
  const rows = f.needs.view.items.filter((i) => (own(i) ? !OVER_THE_BOX.has(i.kind) : !f.live)).map((i) => needRow(i, f.rows))
    .filter((r) => ![r.item.title, r.title, r.details].some((t) => t && LEAVES.test(t)));
  const row = rows.find((r) => own(r.item)) ?? rows[0];
  if (!row) return null;
  const { item, link } = row;
  const t = SAY();
  const bare = currentLang() === "id" && SAYS_IT.has(item.say?.code ?? "");
  return {
    key: item.key, head: bare ? "" : t.head[row.ask ? "question" : item.kind],title: sayOf(item).title, more: 0, label: link?.label ?? t.open,
    act: { kind: "open", href: link?.href ?? hashHref("/managers/needs-you"), ...(link?.jump ? { jump: item } : {}) },
  };
}

function workStep(f: StepFacts): NextStep | null {
  if (f.live || !f.board) return null;
  // Finished work is offered only when it is his to check; the rest its manager checks.
  const of = (state: Step["state"]) => f.board!.steps.filter((s) => s.state === state && (state !== "review" || s.yourCheck) && !s.parked && !LEAVES.test(s.text));
  const step = (list: readonly Step[], head: string, label: string, words: (ids: string) => string): NextStep | null => {
    const [first] = list;
    if (!first) return null;
    const ids = list.slice(0, NAMED_MAX).map((s) => s.id).join(", ");
    return { key: `${first.state}:${first.id}`, head, title: stripTaskId(first.text), more: list.length - 1, label, act: { kind: "write", text: words(ids) } };
  };
  const next = of("next");
  const t = SAY();
  return step(of("doing"), t.notDone, t.goOn, t.goOnText)
    ?? step(of("review"), t.unchecked, t.check, t.checkText)
    ?? step(next, t.next, t.goOn, () => t.nextText(next[0]!.id));
}

/** The one step worth offering now, or null. What waits on him comes before what is left to do. */
export const nextStep = (f: StepFacts): NextStep | null => needStep(f) ?? workStep(f);
