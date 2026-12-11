// The status line text, from Claude Code's stdin JSON and what the facts reader found. Pure: no I/O, so the terminal,
// the preview and the page print the same thing. Docs read 2026-11-30 (code.claude.com/docs/en/statusline): every line
// has to be 4 columns narrower than COLUMNS; a missing or null field is normal, so it is left out, never guessed.
import { contextLevel, type ContextLevel } from "../web/lib/context.level.ts";
import { SLEEP_NO_END } from "../policy/policy.sleep.constants.ts";

export type StatusLineStyle = "standard" | "minimal";

/** What claude-manager's own small files say; every field is absent when it isn't known. */
export interface Facts {
  privacy?: boolean;
  /** ISO end of the running sleep. */
  sleepUntil?: string;
  workers?: number;
  stalled?: number;
  needYou?: number;
  /** Base address of a running local dashboard. */
  dashboard?: string;
  brainSaved?: boolean;
  /** The manager this session runs as: its division's name and its enabled agents, in roster order. */
  team?: { division: string; agents: string[] };
  /** How many divisions exist, Default included; above one the line hints at /division. */
  divisions?: number;
}
export interface RenderOpts { style: StatusLineStyle; columns?: number; color?: boolean; links?: boolean }

export const FALLBACK = "claude-manager: no status data";
const NEEDS_YOU_PATH = "/#/managers/needs-you";
const DEFAULT_COLUMNS = 80;
/** Columns Claude Code keeps for its own spacing. */
const MARGIN = 4;
/** Under this many usable columns everything goes on one line. */
const ONE_LINE_UNDER = 60;
const NAME_MAX = 40;
const BAR_CELLS = 10;
const SEP = " · ";
const ESC = "\x1b";
const DIM = "2";
const COLOR: Record<Exclude<ContextLevel, "ok">, string> = { warn: "33", danger: "31" };
/** The word that goes with the colour, so the meaning never depends on it. */
const WORD: Record<ContextLevel, string> = { ok: "", warn: " high", danger: " very high" };

/** One item; the lowest `keep` is dropped first when the line is too long. */
interface Part { text: string; keep: number; level?: ContextLevel; href?: string; dim?: boolean }

const SEQUENCES = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]?|\x1b[PX^_][^\x1b\x9c]*(?:\x1b\\|\x9c)?/g;
/** `v` as one short plain word: no escape sequence, control, bidi or other invisible character; undefined when nothing is left. */
export function clean(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const text = v.slice(0, 1000).replace(SEQUENCES, "").replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/g, " ").trim();
  const chars = [...text];
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join("")}…` : text || undefined;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const pct = (v: unknown) => { const n = num(v); return n === undefined || n > 999 ? undefined : Math.round(n); };
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pad = (n: number) => String(n).padStart(2, "0");

function bar(p: number): string {
  const full = Math.min(BAR_CELLS, Math.round((p / 100) * BAR_CELLS));
  return "█".repeat(full) + "░".repeat(BAR_CELLS - full);
}

/** The last segment of a folder path, as text to show. */
const folder = (v: unknown) => (typeof v === "string" ? clean(v.split(/[/\\]/).filter(Boolean).at(-1)) : undefined);

function sleepPart(f: Facts, now: Date): Part[] {
  const until = f.sleepUntil ? new Date(f.sleepUntil) : undefined;
  if (f.sleepUntil === SLEEP_NO_END) return [{ text: "Sleep until woken", keep: 8, level: "warn" }];
  return until && until > now ? [{ text: `Sleep until ${pad(until.getHours())}:${pad(until.getMinutes())}`, keep: 8, level: "warn" }] : [];
}

/** `Team: a, b, c +N`: as many names as fit in `max` columns, the rest counted. */
function teamLine(agents: string[], max: number): Part[] {
  if (!agents.length) return [];
  const text = (n: number) => `Team: ${agents.slice(0, n).join(", ")}${n < agents.length ? ` +${agents.length - n}` : ""}`;
  let n = agents.length;
  while (n > 1 && Bun.stringWidth(text(n)) > max) n--;
  return [{ text: text(n), keep: 0 }];
}

function parts(input: Obj, f: Facts, style: StatusLineStyle, now: Date, max: number): [Part[], Part[], Part[]] {
  const model = clean(obj(input.model).display_name) ?? clean(obj(input.model).id);
  const ctx = pct(obj(input.context_window).used_percentage);
  const level = contextLevel(ctx ?? 0);
  const context = (withBar: boolean): Part[] => (ctx === undefined ? [] : [{ text: `Context ${ctx}%${withBar ? ` ${bar(ctx)}` : ""}${WORD[level]}`, keep: 7, level }]);
  const need: Part[] = f.needYou ? [{ text: `${f.needYou} need${f.needYou === 1 ? "s" : ""} you`, keep: 9, level: "danger", ...(f.dashboard ? { href: f.dashboard + NEEDS_YOU_PATH } : {}) }] : [];
  const modelPart: Part[] = model ? [{ text: model, keep: 6 }] : [];
  const sleep = sleepPart(f, now);
  const agent = clean(obj(input.agent).name);
  const division = f.team ? clean(f.team.division) : undefined;
  const n = f.team?.agents.length ?? 0;
  const hint: Part[] = (f.divisions ?? 0) > 1 ? [{ text: "/division", keep: 0, dim: true }] : [];
  const who = (size: string): Part[] => (agent && division ? [{ text: agent, keep: 3 }, { text: `${division} (${size})`, keep: 3 }, ...hint] : []);
  if (style === "minimal") return [[...who(String(n)), ...modelPart, ...context(false), ...sleep, ...need], [], []];

  const ws = obj(input.workspace);
  const project = f.privacy ? undefined : folder(ws.project_dir) ?? folder(ws.current_dir) ?? folder(input.cwd);
  const branch = f.privacy ? undefined : clean(obj(input.worktree).branch);
  const limit = (key: string, label: string): Part[] => {
    const p = pct(obj(obj(input.rate_limits)[key]).used_percentage);
    return p === undefined ? [] : [{ text: `${label} ${p}%${WORD[contextLevel(p)]}`, keep: 5, level: contextLevel(p) }];
  };
  const usd = num(obj(input.cost).total_cost_usd);
  const one: Part[] = [
    ...(division ? who(count(n, "agent", "agents")) : agent ? [{ text: agent, keep: 3 }] : []), ...modelPart, ...(project ? [{ text: project, keep: 4 }] : []), ...(branch ? [{ text: branch, keep: 1 }] : []), ...sleep,
  ];
  const two: Part[] = [
    ...context(true), ...limit("five_hour", "5h"), ...limit("seven_day", "7d"), ...(usd ? [{ text: `est. $${usd.toFixed(2)}`, keep: 2 }] : []),
    ...(f.workers ? [{ text: count(f.workers, "worker", "workers") + (f.stalled ? `, ${f.stalled} stalled` : ""), keep: 4, level: f.stalled ? "warn" as const : "ok" as const }] : []),
    ...need, ...(f.brainSaved ? [{ text: "Notes saved", keep: 0 }] : []),
  ];
  return [one, division ? teamLine((f.team?.agents ?? []).map((a) => clean(a) ?? a), max) : [], two];
}

const width = (line: Part[]) => Bun.stringWidth(line.map((p) => p.text).join(SEP));

/** `text` cut to `max` columns. */
function cut(text: string, max: number): string {
  if (Bun.stringWidth(text) <= max) return text;
  let out = "";
  for (const c of text) {
    if (Bun.stringWidth(`${out}${c}…`) > max) break;
    out += c;
  }
  return `${out}…`;
}

/** Drops the least important parts until the line fits; the last one is cut. */
function fit(line: Part[], max: number): Part[] {
  const out = [...line];
  while (out.length > 1 && width(out) > max) out.splice(out.indexOf(out.reduce((a, b) => (b.keep < a.keep ? b : a))), 1);
  return out.map((p) => ({ ...p, text: cut(p.text, max) }));
}

function paint(p: Part, o: RenderOpts): string {
  const code = p.level && p.level !== "ok" ? COLOR[p.level] : p.dim ? DIM : undefined;
  const text = o.color && code ? `${ESC}[${code}m${p.text}${ESC}[0m` : p.text;
  return o.links && p.href ? `${ESC}]8;;${p.href}\x07${text}${ESC}]8;;\x07` : text;
}

/** One or two lines, never wider than the terminal; FALLBACK when there is nothing to show. */
export function renderStatusLine(input: unknown, facts: Facts, o: RenderOpts, now = new Date()): string[] {
  const columns = Number.isInteger(o.columns) && o.columns! > 0 ? o.columns! : DEFAULT_COLUMNS;
  const max = Math.max(1, columns - MARGIN);
  const [one, team, two] = parts(obj(input), facts, o.style, now, max);
  const lines = (max < ONE_LINE_UNDER ? [[...one, ...two]] : [one, team, two]).filter((l) => l.length).map((l) => fit(l, max).map((p) => paint(p, o)).join(SEP));
  return lines.length ? lines : [cut(FALLBACK, max)];
}

const SAMPLE = {
  agent: { name: "frontend-manager" }, model: { display_name: "Opus" }, workspace: { project_dir: "/work/shop" }, cost: { total_cost_usd: 1.25 },
  context_window: { used_percentage: 71 }, rate_limits: { five_hour: { used_percentage: 34 }, seven_day: { used_percentage: 52 } },
};
const SAMPLE_TEAM = { division: "Frontend", agents: ["architect", "coder", "tester", "reviewer", "writer", "Explore"] };
const PREVIEW_COLUMNS = 120;
/** The same renderer on made-up numbers: what a style looks like. */
export const previewStatusLine = (style: StatusLineStyle, privacy = false): string[] => renderStatusLine(SAMPLE, { workers: 1, needYou: 2, privacy, team: SAMPLE_TEAM }, { style, columns: PREVIEW_COLUMNS });
