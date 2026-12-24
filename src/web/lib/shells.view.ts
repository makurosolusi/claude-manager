// Pure view helpers of background shells: the chip's text and tone, matching a board row to a shell, and the jump to the tool row.
import type { ShellInfo, ShellState } from "../../host/shells.types.ts";
import { words } from "../../lang/lang.ts";
import { botName } from "./bot.persona.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration } from "./format.ts";

const SAY = words(
  {
    hours: (h: number, mm: string) => `${h}h ${mm}m`, left: (span: string) => ` · ~${span} left`, ended: (at: string) => `ended ${at}`,
    declared: "declared in the command", class: "typical for this kind of command", history: "from earlier runs",
  },
  {
    hours: (h, mm) => `${h} jam ${mm} mnt`, left: (span) => ` · ~${span} lagi`, ended: (at) => `selesai ${at}`,
    declared: "disebut di perintahnya", class: "lazim untuk perintah seperti ini", history: "dari yang sebelumnya",
  },
);

/** DOM id of a tool row, so the drawer can scroll to the call that started the shell. */
export const toolAnchor = (toolUseId: string): string => `tool-${toolUseId}`;

/** "24m", "40s", "1h 05m". */
export const fmtShellSpan = (ms: number): string => {
  const h = Math.floor(ms / 3_600_000);
  return h >= 1 ? SAY().hours(h, String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0")) : fmtDuration(ms);
};
const span = fmtShellSpan;

/**
 * What the chip says besides the command: "7/40 · ~18m left" when the command reports progress, else "24m / ~10m" (elapsed against expected);
 * null when it has neither (the chip then shows its plain clock).
 */
export function chipText(info: ShellInfo | undefined, now: number): string | null {
  if (!info) return null;
  const p = info.progress;
  if (p) return `${p.done}/${p.total}${p.etaMs !== undefined ? SAY().left(span(p.etaMs)) : ""}`;
  return info.expectedMs ? `${span(now - info.startedAt)} / ~${span(info.expectedMs)}` : null;
}

/** "ended 2:41 PM": the time the host found the command gone, in the viewer's locale. */
export const endedText = (endedAt: number, locale?: string): string => SAY().ended(new Date(endedAt).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }));

const ENV_ASSIGN = /^[A-Za-z_]\w*=\S*$/;
const SUBCOMMAND = /^[A-Za-z][\w:-]*$/;
/** The helper that started a command, named as its worker card names it ("Cody"); undefined for the manager's own. */
export const helperName = (info: ShellInfo | undefined): string | undefined => (info?.helper ? botName(info.helper) : undefined);

const RUNNERS = new Set(["bun", "npm", "pnpm", "yarn"]);

/** "git push", "bun test", "bun run dev" (a package script keeps its name): the program and its subcommand, without `cd … &&`, env var prefixes, flags, paths or what follows a pipe or `&&`; "" for an empty command. */
export function cmdSummary(cmd: string): string {
  for (const part of cmd.split(/&&|\|\||[;|\n]/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    while (words.length && ENV_ASSIGN.test(words[0]!)) words.shift();
    const prog = words[0];
    if (!prog || prog === "cd" || prog === "export") continue;
    const name = prog.split("/").pop()!;
    const [sub, script] = words.slice(1);
    if (!sub || !SUBCOMMAND.test(sub)) return name;
    return `${name} ${sub}${sub === "run" && RUNNERS.has(name) && script && SUBCOMMAND.test(script) ? ` ${script}` : ""}`;
  }
  return "";
}

/** Amber when late, red when very late; the host decides the state. */
export const chipTone = (state: ShellState | undefined): ToneKey | null => (state === "late" ? "warning" : state === "very-late" ? "danger" : null);

/** The shell a board row stands for: by its task id; a row from an older host has none, and then only an identical command matches (never a prefix). */
export const shellOfRow = (shells: readonly ShellInfo[], last: string, taskId?: string): ShellInfo | undefined =>
  taskId ? shells.find((s) => s.taskId === taskId) : shells.find((s) => s.cmd === last);

/** Fired on `window` before a jump: the tool group that holds the call opens itself, since a collapsed group has no row in the page. */
export const REVEAL_TOOL_EVENT = "cm-reveal-tool";
/** True when a group of calls holds the call `toolUseId`. */
export const groupHolds = (tools: readonly { id: string }[], toolUseId: string): boolean => tools.some((t) => t.id === toolUseId);

const HIGHLIGHT_MS = 2000;
const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
/** Opens the group holding the call, scrolls to its tool row and flashes a ring on it; false when the row is not on the page. */
export async function jumpToTool(toolUseId: string): Promise<boolean> {
  window.dispatchEvent(new CustomEvent(REVEAL_TOOL_EVENT, { detail: toolUseId }));
  let row = document.getElementById(toolAnchor(toolUseId));
  // React applies the group's open state a frame or two later.
  for (let tries = 0; !row && tries < 2; tries++) { await nextFrame(); row = document.getElementById(toolAnchor(toolUseId)); }
  if (!row) return false;
  row.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  row.classList.add("ring-2", "ring-ring");
  setTimeout(() => row.classList.remove("ring-2", "ring-ring"), HIGHLIGHT_MS);
  return true;
}

/** "10m (declared in the command)", or null when no expected time is known. */
export function expectedText(info: ShellInfo): string | null {
  if (!info.expectedMs) return null;
  const how = SAY()[info.expectSource ?? "class"];
  return `${span(info.expectedMs)} (${how})`;
}
