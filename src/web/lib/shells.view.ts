// Pure view helpers of background shells: the chip's text and tone, matching a board row to a shell, and the jump to the tool row.
import type { ShellInfo, ShellState } from "../../host/shells.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration } from "./format.ts";

/** DOM id of a tool row, so the drawer can scroll to the call that started the shell. */
export const toolAnchor = (toolUseId: string): string => `tool-${toolUseId}`;

/** "24m", "40s", "1h 05m". */
export const fmtShellSpan = (ms: number): string => {
  const h = Math.floor(ms / 3_600_000);
  return h >= 1 ? `${h}h ${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0")}m` : fmtDuration(ms);
};
const span = fmtShellSpan;

/**
 * What the chip says besides the command: "7/40 · ~18m left" when the command reports progress, else "24m / ~10m" (elapsed against expected);
 * null when it has neither (the chip then shows its plain clock).
 */
export function chipText(info: ShellInfo | undefined, now: number): string | null {
  if (!info) return null;
  const p = info.progress;
  if (p) return `${p.done}/${p.total}${p.etaMs !== undefined ? ` · ~${span(p.etaMs)} left` : ""}`;
  return info.expectedMs ? `${span(now - info.startedAt)} / ~${span(info.expectedMs)}` : null;
}

/** Amber when late, red when very late; the host decides the state. */
export const chipTone = (state: ShellState | undefined): ToneKey | null => (state === "late" ? "warning" : state === "very-late" ? "danger" : null);

/** The shell a board row stands for: the board names it by its command text only (maybe cut with an ellipsis). */
export const shellOfRow = (shells: readonly ShellInfo[], last: string): ShellInfo | undefined =>
  shells.find((s) => s.cmd === last) ?? shells.find((s) => s.cmd.startsWith(last.replace(/…$/, "")));

const HIGHLIGHT_MS = 2000;
/** Scrolls to the tool row of a call and flashes a ring on it; false when the row is not on the page. */
export function jumpToTool(toolUseId: string): boolean {
  const row = document.getElementById(toolAnchor(toolUseId));
  if (!row) return false;
  row.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  row.classList.add("ring-2", "ring-ring");
  setTimeout(() => row.classList.remove("ring-2", "ring-ring"), HIGHLIGHT_MS);
  return true;
}

/** "10m (declared in the command)", or null when no expected time is known. */
export function expectedText(info: ShellInfo): string | null {
  if (!info.expectedMs) return null;
  const how = { declared: "declared in the command", class: "typical for this kind of command", history: "from earlier runs" }[info.expectSource ?? "class"];
  return `${span(info.expectedMs)} (${how})`;
}
