import { TOOL_GROUPS, type Reach, type ToolGroup, type ToolRow, type ToolUse } from "../../tools/tools.types.ts";
import { fmtRelative } from "@/lib/format.ts";
import { TOOLS_SAY } from "@/lib/tools.words.ts";
import { currentLang } from "../../lang/lang.ts";

/** The quick filter of the summary tiles; "" shows every tool. */
export type ToolShow = "" | "new" | "unused" | "risky";

export interface ToolFilter { q: string; show: ToolShow; origin: string[]; reach: string[]; role: string[] }

/** Real use by tool name; undefined while it is not known. */
export type UseMap = ReadonlyMap<string, ToolUse> | undefined;

const SHOWS: readonly ToolShow[] = ["new", "unused", "risky"];

export const filterOf = (p: URLSearchParams): ToolFilter => ({
  q: p.get("q") ?? "",
  show: SHOWS.find((s) => s === p.get("show")) ?? "",
  origin: p.getAll("origin"), reach: p.getAll("reach"), role: p.getAll("role"),
});

export const isFiltering = (f: ToolFilter): boolean => !!(f.q || f.show || f.origin.length || f.reach.length || f.role.length);

/** "mcp__cm__telegram_photo" reads "Telegram photo", "WebFetch" reads "Web fetch". */
export function toolTitle(name: string): string {
  const said = name.replace(/^mcp__.+?__/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim()
    .replace(/\b[A-Z](?=[a-z])/g, (c) => c.toLowerCase());
  return said ? said[0]!.toUpperCase() + said.slice(1) : name;
}

export const purposeOf = (row: ToolRow): string => row.does?.[currentLang()] ?? TOOLS_SAY().noPurpose;

export const isRisky = (row: ToolRow): boolean => !!row.reach?.some((r) => r === "sends" || r === "permanent");

/** The chips of a tool: "Only looks" only when that is all it does; null when nobody checked it. */
export const reachChips = (reach: Reach[] | null): Reach[] | null => (reach && reach.length > 1 ? reach.filter((r) => r !== "reads") : reach);

/** "today", "yesterday", else the age or the date. */
export function lastUsed(iso: string, now: number): string {
  const day = (t: number) => new Date(t).toDateString();
  const at = Date.parse(iso);
  if (day(at) === day(now)) return TOOLS_SAY().today;
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  return day(at) === before.toDateString() ? TOOLS_SAY().yesterday : fmtRelative(iso, now);
}

export const useLine = (use: UseMap, name: string, now: number): string => {
  const u = use?.get(name), say = TOOLS_SAY();
  return u ? say.used(u.total, lastUsed(u.lastAt, now)) : say.never;
};

export const shortDate = (iso: string): string => new Date(iso).toLocaleDateString(currentLang() === "id" ? "id-ID" : "en-US", { day: "numeric", month: "short" });

/** The numbers of the summary; `unused` is undefined until use is known. */
export const toolStats = (rows: readonly ToolRow[], use: UseMap) => ({
  all: rows.length,
  fresh: rows.filter((r) => r.isNew).length,
  unused: use && rows.filter((r) => !use.has(r.name)).length,
  risky: rows.filter(isRisky).length,
});

export function filterTools(rows: readonly ToolRow[], f: ToolFilter, use: UseMap): ToolRow[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (f.show === "new" && !r.isNew) return false;
    // Until use is known nothing can be called unused.
    if (f.show === "unused" && (!use || use.has(r.name))) return false;
    if (f.show === "risky" && !isRisky(r)) return false;
    if (f.origin.length && !f.origin.includes(r.origin)) return false;
    if (f.reach.length && !f.reach.some((x) => r.reach?.includes(x as Reach))) return false;
    if (f.role.length && !r.roles.some((x) => x.access !== "no" && f.role.includes(x.name))) return false;
    const text = `${toolTitle(r.name)} ${r.name} ${purposeOf(r)} ${r.server ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export interface ToolSection { id: ToolGroup | "undescribed"; rows: ToolRow[] }

/** Sections in the fixed group order, names in order inside; tools nobody described come last. Never reordered by what is new. */
export function toolSections(rows: readonly ToolRow[]): ToolSection[] {
  const sorted = [...rows].sort((a, b) => toolTitle(a.name).localeCompare(toolTitle(b.name)) || a.name.localeCompare(b.name));
  return [...TOOL_GROUPS, "undescribed" as const]
    .map((id) => ({ id, rows: sorted.filter((r) => (r.does === null ? "undescribed" : r.group) === id) }))
    .filter((s) => s.rows.length);
}
