import type { WorkerView } from "../../host/workers.types.ts";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";
import { pillText } from "./workspace.changes.ts";

// What the manager chat's activity strip shows: which workers get a chip, the "+N" overflow, the Team toggle's words
// and the one-line outcome of a finished turn. Pure; every value comes from data the page already holds.

/** Most chips shown inline when the width is unknown; the rest fold into one "+N" chip. */
export const MAX_CHIPS = 4;
/** The chip grid: each chip is at least this wide (px), the gap between them, and how many rows show before "+N more". */
export const CHIP_MIN_PX = 220;
export const CHIP_GAP_PX = 8;
export const CHIP_ROWS = 2;
/** The grid's initial column guess, before the strip is measured. */
export const CHIP_COLUMNS_GUESS = 2;

/** How many columns an auto-fill grid of `CHIP_MIN_PX` cells makes in `width` px (at least one). */
export const gridColumns = (width: number): number => Math.max(1, Math.floor((width + CHIP_GAP_PX) / (CHIP_MIN_PX + CHIP_GAP_PX)));

/** How many chips to draw: all when they fit `rows` rows, else one cell fewer, which the "+N more" chip takes. */
export function chipCapacity(total: number, columns: number, rows = CHIP_ROWS): number {
  const cells = Math.max(1, columns) * rows;
  return total <= cells ? total : Math.max(1, cells - 1);
}
/** A finished worker keeps its chip this long (ms), so the owner sees what just came back. */
export const RECENT_MS = 10 * 60_000;

export type ChipState = "running" | "done" | "failed" | "blocked" | "stopped";

/** One worker as the strip shows it. */
export interface Chip {
  taskId: string;
  role: string;
  nick: string;
  /** The brief's title (its description), else the nickname. */
  title: string;
  state: ChipState;
  /** The last tool it used (raw name), or null before its first. */
  lastTool: string | null;
  startedAt: string;
  endedAt?: string;
  result?: string;
  toolUseId?: string;
}

/** A worker's state for the strip: paused or silent-stalled counts as blocked. */
export function chipState(w: Pick<WorkerView, "status" | "stalled">): ChipState {
  if (w.status === "paused" || (w.stalled && (w.status === "running" || w.status === "stopping"))) return "blocked";
  if (w.status === "running" || w.status === "stopping") return "running";
  if (w.status === "completed") return "done";
  return w.status === "failed" ? "failed" : "stopped";
}

const isLive = (s: ChipState) => s === "running" || s === "blocked";

/** Every worker as a chip: the live ones first (oldest start first), then the finished, newest end first. */
export function allChips(workers: readonly WorkerView[] | null, nickOf: (type: string) => string): Chip[] {
  const chips = (workers ?? []).map((w): Chip => ({
    taskId: w.taskId, role: w.type, nick: nickOf(w.type), title: w.description.trim() || nickOf(w.type), state: chipState(w),
    lastTool: w.lastTool, startedAt: w.startedAt, ...(w.endedAt ? { endedAt: w.endedAt } : {}), ...(w.result ? { result: w.result } : {}), ...(w.toolUseId ? { toolUseId: w.toolUseId } : {}),
  }));
  const at = (c: Chip) => c.endedAt ?? c.startedAt;
  return [...chips.filter((c) => isLive(c.state)).sort((a, b) => a.startedAt.localeCompare(b.startedAt)), ...chips.filter((c) => !isLive(c.state)).sort((a, b) => at(b).localeCompare(at(a)))];
}

/** The chips worth a place inline: every live one, and a finished one only while it is recent. */
export function inlineChips(chips: readonly Chip[], nowMs: number, recentMs = RECENT_MS): Chip[] {
  return chips.filter((c) => isLive(c.state) || nowMs - Date.parse(c.endedAt ?? c.startedAt) <= recentMs);
}

/** The first `max` chips to draw and the ones folded into "+N". */
export function splitChips(chips: readonly Chip[], max = MAX_CHIPS): { shown: Chip[]; hidden: Chip[] } {
  return { shown: chips.slice(0, max), hidden: chips.slice(max) };
}

const SAY = words(
  { hide: "Hide", team: (working: number) => (working > 0 ? `Team · ${working} working` : "Team") },
  { hide: "Sembunyikan", team: (working) => (working > 0 ? `${fmtInt(working)} helper bekerja` : "Helper") },
);
/** The Team toggle's words: "Hide" when open, else "Team · 3 working" (Indonesian: "3 helper bekerja"), without the count when none work. */
export const toggleLabel = (working: number, expanded: boolean): string => (expanded ? SAY().hide : SAY().team(working));

/** The entries one owner message produced: its turn entry and any entry filed under that turn. */
export const turnEntries = (entries: readonly ChangeEntry[], userUuid: string | null | undefined): ChangeEntry[] =>
  userUuid ? entries.filter((e) => e.id === userUuid || e.turnId === userUuid) : [];

/** "2 files changed +12 −4" for a finished turn, with the entry "View changes" opens; null when nothing was recorded (never guessed). */
export function outcomeLine(entries: readonly ChangeEntry[]): { text: string; entryId: string } | null {
  const done = entries.filter((e) => e.state === "done" && e.files.length > 0);
  if (!done.length) return null;
  const files = new Map(done.flatMap((e) => e.files).map((f) => [f.path, f]));
  const text = pillText({ files: [...files.values()], added: done.reduce((n, e) => n + e.added, 0), removed: done.reduce((n, e) => n + e.removed, 0) });
  return text ? { text, entryId: (done.find((e) => e.kind === "turn") ?? done[0]!).id } : null;
}
