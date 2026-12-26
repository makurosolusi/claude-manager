import { chatState, factsOfRow } from "../../board/work.state.ts";
import { SENTENCE_SAY } from "../components/managers.page.words.ts";
import { fmtTime } from "./format.ts";
import type { RowStatus } from "./managers.status.ts";
import type { UnifiedRow } from "./managers.unified.ts";
import { clockAt } from "./workspace.dock.read.ts";
import { taskText } from "./workspace.team.ts";

// One sentence per manager row: what it does or waits for. The first matching rule wins. Pure: `now` is passed in.

export type SentenceRule = "failed" | "waits" | "stuck" | "working" | "resting" | "next" | "debt" | "ready";
export interface ManagerSentence { rule: SentenceRule; text: string; level: "good" | "warn" | "bad" | "unknown" }

const RESTING: readonly RowStatus["key"][] = ["sleeping", "stopped", "paused", "ended"];
const MS_PER_MIN = 60_000;

/** The label and its reason as one sentence; the label is left out where the reason already starts with it. */
const statusWords = (s: RowStatus): string => (!s.reason ? s.label : s.reason.startsWith(s.label) ? s.reason : `${s.label} · ${s.reason}`);

/** The time alone would read as today's, so an earlier day is said too. */
const whenAt = (ms: number, now: number): string => (new Date(ms).toDateString() === new Date(now).toDateString() ? clockAt(ms) : fmtTime(new Date(ms).toISOString(), now));

/** What the chat does now; a row from an older host has no `state`, so it is read from the row's own facts. */
const workOf = (r: UnifiedRow, now: number) => (r.m ? r.m.board?.state ?? chatState(factsOfRow(r.m), now) : undefined);

/** `hidePaths`: privacy mode, unknown counts as on. */
export function managerSentence(row: UnifiedRow, now: number, hidePaths?: boolean): ManagerSentence {
  const t = SENTENCE_SAY();
  const { status: s, m } = row;
  const board = m?.board;
  const view = workOf(row, now);
  const owner = m?.waitingOn?.kind === "owner" ? m.waitingOn : null;
  const say = (rule: SentenceRule, text: string, level: ManagerSentence["level"]): ManagerSentence => ({ rule, text: taskText(text, hidePaths), level });
  const progress = board && board.total > 0 ? t.progress(board.done, board.total) : "";
  const joined = (...parts: string[]) => parts.filter(Boolean).join(", ");

  if (s.tone === "danger") return say("failed", statusWords(s), "bad");

  if (s.key === "needs_you" || view?.state === "waiting") {
    // A terminal session is answered in its terminal, which its own reason says.
    if (!m) return say("waits", statusWords(s), "warn");
    // Only what the host sent: the facts guessed for an older host's row name no kind and no time.
    const sent = board?.state?.state === "waiting" ? board.state : undefined;
    const since = owner ? Date.parse(owner.since) : sent?.since ?? NaN;
    const approval = owner ? owner.what !== "question" : sent?.reason === "approval";
    const what = approval ? t.approval(owner?.tool) : t.answer;
    return say("waits", Number.isFinite(since) ? t.since(what, whenAt(since, now)) : what, "warn");
  }

  if (s.key === "stuck" || (board?.stalled && row.running)) {
    // Only the row's own "stuck" knows for how long; a stalled board does not.
    const last = s.key === "stuck" && m ? Date.parse(m.lastEventAt ?? m.createdAt) : NaN;
    return say("stuck", Number.isFinite(last) ? t.stuckFor(Math.max(1, Math.round((now - last) / MS_PER_MIN))) : t.stuck, "warn");
  }

  const helpers = row.workers ?? 0;
  const idle = s.key === "idle";
  if (s.key === "working" || s.key === "starting" || (idle && (helpers > 0 || m?.waitingOn?.kind === "workers" || view?.state === "working"))) {
    // No step name: `board.step` is the running step or else the next one, and the row cannot tell which.
    return say("working", joined(idle ? t.working : s.label, progress, helpers > 0 ? t.helpers(helpers) : ""), "good");
  }

  if (RESTING.includes(s.key) || m?.waitingOn?.kind === "timer") return say("resting", statusWords(s), s.tone === "warning" ? "warn" : "good");

  if (board && board.total > board.done) {
    // Nothing runs on an idle chat, so here `board.step` is the next one. Its "T-12 " id is left out.
    const step = board.step?.replace(/^T-\d+\s+/, "");
    return say("next", joined(step ? t.next(step) : t.idle, progress), "good");
  }

  if (board?.card && board.card !== "open" && board.debt > 0) return say("debt", `${t.finished}; ${t.debt(board.debt)}`, "good");

  const at = view?.since ?? Date.parse(row.lastActivity ?? "");
  return say("ready", Number.isFinite(at) ? t.since(t.ready, whenAt(at, now)) : t.ready, "good");
}

/** The status's own reason where the sentence does not already say it (helper names, a terminal's activity), else "". */
export function unsaidReason(row: UnifiedRow, rule: SentenceRule): string {
  const { status: s, m } = row;
  if (rule === "failed" || rule === "resting" || s.key === "stuck") return "";
  if (rule === "waits" && (s.key === "needs_you" || s.key === "idle")) return "";
  // A quiet dashboard chat's reason is "ready for your next message".
  if (m && !m.waitingOn && (rule === "next" || rule === "debt" || rule === "ready")) return "";
  return s.reason ?? "";
}

/** What the hover adds to the sentence: debt it did not say and the last closing card. */
export function sentenceMore(row: UnifiedRow, rule: SentenceRule): string {
  const board = row.m?.board;
  if (!board) return "";
  const t = SENTENCE_SAY();
  return [rule !== "debt" && board.debt > 0 ? t.debt(board.debt) : "", board.card ? (board.card === "open" ? t.cardOpen : t.cardDone) : ""].filter(Boolean).join(" · ");
}
