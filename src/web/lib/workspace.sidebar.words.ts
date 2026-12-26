import { words } from "../../lang/lang.ts";
import { projectState, type WorkReason, type WorkView } from "../../board/work.state.ts";
import { fmtClock, fmtTime } from "./format.ts";
import { modelShort } from "./workspace.model.ts";
import type { ChatLine } from "./workspace.sidebar.model.ts";

// What the sidebar says about a state (board/work.state.ts decides it): a few plain words where they matter, and a mark for the
// three states that mean something at a glance. An idle or sleeping chat says nothing.

export type Mark = "working" | "waiting" | "failed" | "paused";
/** The states a chat is busy with, the most urgent first. A pause is not one. */
export const MARKS: readonly Exclude<Mark, "paused">[] = ["waiting", "failed", "working"];
/** Pauses the sidebar shows. A chat he stopped himself, or one asleep, is not one. */
const PAUSES: ReadonlySet<WorkReason> = new Set<WorkReason>(["budget", "connection", "resuming"]);
export const markOf = (v: WorkView): Mark | null => MARKS.find((m) => m === v.state) ?? (v.state === "paused" && PAUSES.has(v.reason) ? "paused" : null);

/** The words of the states, in the language in use; the sidebar's header and marks use the same ones. */
export const STATE_SAY = words(
  {
    working: "Working", waiting: "Waiting for you", failed: "Stopped by an error", asking: "Working, has a question", stopped: "Stopped by you", pausedMark: "Paused", resumingAt: (at: string) => `Paused: starts again at ${at}`,
    paused: { budget: "Paused: spending limit", connection: "Paused: no connection", resuming: "Paused: starts again soon" },
    atIt: (names: string) => `${names} working`, busy: (n: number) => `${n} working`, waitingN: (n: number) => `${n} waiting for you`, failedN: (n: number) => `${n} stopped by an error`,
  },
  {
    working: "Bekerja", waiting: "Menunggu Anda", failed: "Berhenti karena error", asking: "Bekerja, ada pertanyaan", stopped: "Anda hentikan", pausedMark: "Dijeda", resumingAt: (at) => `Dijeda: lanjut pukul ${at}`,
    paused: { budget: "Dijeda: batas biaya", connection: "Dijeda: tanpa koneksi", resuming: "Dijeda: segera lanjut" },
    atIt: (names) => `${names} bekerja`, busy: (n) => `${n} bekerja`, waitingN: (n) => `${n} menunggu Anda`, failedN: (n) => `${n} berhenti karena error`,
  },
);

/** The words of a pause; a resume still ahead names its time, with the day when that is not today. */
function pausedWords({ reason, until }: WorkView, now: number): string | undefined {
  const t = STATE_SAY();
  const at = until ? Date.parse(until) : NaN;
  if (reason !== "resuming" || !(at > now)) return (t.paused as Partial<Record<WorkReason, string>>)[reason];
  const when = new Date(at);
  return t.resumingAt(when.toDateString() === new Date(now).toDateString() ? fmtClock(when) : fmtTime(until, now));
}

/** The words of one chat, "" when there is nothing to say. */
export function chatWords(v: WorkView, now: number = Date.now()): string {
  const t = STATE_SAY();
  if (v.state === "waiting") return t.waiting;
  if (v.state === "failed") return t.failed;
  if (v.state === "working") return v.asks > 0 ? t.asking : t.working;
  return v.state === "paused" ? v.reason === "stopped" ? t.stopped : pausedWords(v, now) ?? "" : "";
}

/** What hovering a chat tells, a line each: its title, its robot and who runs it, the model, which workers are at it, and the Work board's summary. */
export function chatHint(c: ChatLine, o: { /** "Run by Max · Default" */ by?: string; workers: readonly string[]; board?: string }): string {
  const robot = [c.call ?? c.animal, o.by].filter(Boolean).join(" · ");
  return [c.title, robot, c.model && modelShort(c.model), o.workers.length > 0 && STATE_SAY().atIt(o.workers.join(", ")), o.board].filter(Boolean).join("\n");
}

/** The words of a project out of its chats: the most urgent state (with its number from two on), and how many work beside it. */
export function projectWords(chats: readonly WorkView[], now: number = Date.now()): string {
  const t = STATE_SAY();
  const count = (state: WorkView["state"]) => chats.filter((c) => c.state === state).length;
  const working = count("working") ? t.busy(count("working")) : "";
  const top = projectState(chats).state;
  if (top === "waiting" || top === "failed") {
    const n = count(top);
    const said = top === "waiting" ? (n > 1 ? t.waitingN(n) : t.waiting) : n > 1 ? t.failedN(n) : t.failed;
    return working ? `${said}, ${working}` : said;
  }
  return working || (chats.map((c) => (c.state === "paused" ? pausedWords(c, now) : undefined)).find(Boolean) ?? "");
}
