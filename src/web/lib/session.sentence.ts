import { words } from "../../lang/lang.ts";
import type { LiveSession, TimelineItem } from "../../server/dashboard.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { RequestRow } from "../../server/session.detail.types.ts";
import type { OtherRow } from "../components/managers.others.tsx";
import { LIVE_SAY } from "../components/live.page.words.ts";
import { CONTEXT_DANGER_PCT } from "./context.level.ts";
import { fmtRelative } from "./format.ts";
import { usedPct } from "./live.table.ts";
import { managerSentence, type ManagerSentence, type SentenceRule } from "./managers.sentence.ts";
import { unifiedRows } from "./managers.unified.ts";
import { sessionStatus } from "./status.level.ts";
import { taskText } from "./workspace.team.ts";

// The plain sentences of Live sessions and of a session's page. Pure: `now` is passed in.

/** `primary`: this row's Continue button is the thing to press. */
export interface LiveLine { rule: 1 | 2 | 3 | 4; text: string; level: ManagerSentence["level"]; primary: boolean }

const URGENT: readonly SentenceRule[] = ["failed", "waits", "stuck"];
const BUSY: readonly SentenceRule[] = ["working", "next"];

/** The second line of a Live row, or null. `manager` is set for a dashboard chat, `outside` for a session that can be continued. */
export function liveLine(session: LiveSession, manager: ManagerRow | undefined, outside: OtherRow | undefined, now: number, hidePaths?: boolean): LiveLine | null {
  const row = manager && unifiedRows({ managers: [manager], others: [], now, home: null });
  const own = row && managerSentence((row.running[0] ?? row.saved[0])!, now, hidePaths);
  const fromManager = (rule: 1 | 4): LiveLine => ({ rule, text: own!.text, level: own!.level, primary: false });
  if (own && URGENT.includes(own.rule)) return fromManager(1);
  // The page cannot read whether tidying is on, so it promises nothing.
  if (usedPct(session) >= CONTEXT_DANGER_PCT) return { rule: manager ? 2 : 3, text: LIVE_SAY().nearlyFull, level: "warn", primary: !manager && !!outside };
  return own && BUSY.includes(own.rule) ? fromManager(4) : null;
}

/** The full stop after a quote, unless the quoted text already ends a sentence. */
const stopAfter = (quoted: string) => (/[.!?…]$/.test(quoted) ? "" : ".");

export const SESSION_SAY = words(
  {
    asked: (text: string) => `Asked: "${text}"${stopAfter(text)}`,finished: (ago: string) => `Claude finished its answer ${ago}.`, cut: "It stopped in the middle of a step.", working: "Still working.",
    done: (done: number, total: number) => `${done} of ${total} done`, questions: (n: number) => `${n} ${n === 1 ? "question" : "questions"} open`, openChat: "Open chat", loading: "Loading summary", empty: "Nothing has run in this chat yet.",
  },
  {
    asked: (text) => `Diminta: "${text}"${stopAfter(text)}`,finished: (ago) => `Claude selesai menjawab ${ago}.`, cut: "Berhenti di tengah langkah.", working: "Masih bekerja.",
    done: (done, total) => `${done} dari ${total} selesai`, questions: (n) => `${n} pertanyaan terbuka`, openChat: "Buka chat", loading: "Memuat ringkasan", empty: "Belum ada yang berjalan di chat ini.",
  },
);

/**
 * Sources that say he typed the prompt. A dashboard chat stores his messages as `sdk`, the same as the ones the app writes,
 * so those are never quoted as his.
 */
const HIS_SOURCES: readonly string[] = ["human", "typed"];
/** Claude Code's own command output and the app's notes: nobody asked these. */
const NOT_A_REQUEST = /^\s*(<|\[claude-manager\])/;
const ASKED_MAX = 120;

const isRequest = (p: TimelineItem): boolean => p.source !== "task-notification" && !!p.text && !NOT_A_REQUEST.test(p.text);

/** A prompt newer than `ts`, so that answer belongs to an earlier question; his counts even when its text is not stored. */
const askedSince = (prompts: readonly TimelineItem[], ts: string): boolean =>
  prompts.some((p) => Date.parse(p.ts) > Date.parse(ts) && (isRequest(p) || (!p.text && HIS_SOURCES.includes(p.source ?? ""))));

/** The newest request in `prompts` (oldest first) when it is clearly his, else "". */
function askedText(prompts: readonly TimelineItem[], hidePaths: boolean | undefined): string {
  const last = prompts.findLast(isRequest);
  if (!last || !HIS_SOURCES.includes(last.source ?? "")) return "";
  const text = taskText(last.text!, hidePaths).replace(/\s+/g, " ").trim();
  return text.length > ASKED_MAX ? `${text.slice(0, ASKED_MAX).trimEnd()}…` : text;
}

export interface SessionSentenceInput {
  /** The last page of the main agent's prompts; undefined when not read. */
  prompts: readonly TimelineItem[] | undefined;
  /** The newest request of the session; undefined when not read. */
  last: Pick<RequestRow, "ts" | "stop_reason" | "agent_id"> | undefined;
  lastTs: string | null;
  /** Set for a dashboard chat. */
  manager?: ManagerRow;
  now: number;
  hidePaths?: boolean;
}

/** Up to three sentences: what was asked, how it ended, what is left open. A part without facts is left out; "" when all are. */
export function sessionSentence({ prompts, last, lastTs, manager, now, hidePaths }: SessionSentenceInput): string {
  const t = SESSION_SAY();
  const asked = prompts ? askedText(prompts, hidePaths) : "";
  const status = sessionStatus(lastTs, now);
  let outcome = "";
  if (last && manager?.waitingOn?.kind !== "owner" && !askedSince(prompts ?? [], last.ts)) {
    const main = last.agent_id === null;
    if (main && last.stop_reason === "end_turn") outcome = t.finished(fmtRelative(last.ts, now));
    else if (main && last.stop_reason === "tool_use" && status === "ended") outcome = t.cut;
    else if (status === "live" && (!main || last.stop_reason === "tool_use" || last.stop_reason === null)) outcome = t.working;
  }
  const board = manager?.board;
  const questions = board?.state?.asks ?? 0;
  const open = board ? [board.total > 0 ? t.done(board.done, board.total) : "", questions > 0 ? t.questions(questions) : ""].filter(Boolean).join(", ") : "";
  return [asked && t.asked(asked), outcome, open && `${open}.`].filter(Boolean).join(" ");
}
