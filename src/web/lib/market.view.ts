import { SAY } from "./market.words.ts";

export const MARKET_PATH = "/market";
export const MARKET_API = "/api/market";
export const MARKET_TABS = [{ id: "browse", label: "Browse" }, { id: "divisions", label: "Divisions" }, { id: "installed", label: "Installed" }] as const;
export type MarketTab = (typeof MARKET_TABS)[number]["id"];
export const MARKET_SORTS = [{ id: "downloads", get label() { return SAY().popular; } }, { id: "updated", get label() { return SAY().updated; } }, { id: "rating", get label() { return SAY().rated; } }] as const;
export const DETAIL_TABS = [{ id: "overview", label: "Overview" }, { id: "permissions", label: "Permissions" }, { id: "versions", label: "Versions" }, { id: "reviews", label: "Reviews" }] as const;
export type DetailTab = (typeof DETAIL_TABS)[number]["id"];
export const detailTabOf = (v: string | null): DetailTab => DETAIL_TABS.find((t) => t.id === v)?.id ?? "overview";
/** Tools that can run commands, write files or reach the network; same set as the plugin hire preview. */
const HIGH_RISK = ["Bash", "Write", "Edit", "WebFetch"];
export const isMarketTab = (v: string | null): v is MarketTab => MARKET_TABS.some((t) => t.id === v);
export const toolRiskOf = (name: string): { name: string; risk: "high" | "normal" } => ({ name, risk: HIGH_RISK.includes(name) || name.startsWith("mcp__") ? "high" : "normal" });
/** One line on what `tool` allows; MCP tools name their server. */
export function toolText(tool: string): string {
  if (tool.startsWith("mcp__")) return SAY().mcpTool(tool.split("__")[1] ?? "");
  return SAY().tools[tool] ?? SAY().otherTool;
}

/** Why an address cannot be a market, mirroring the server's rule (https, or http on this machine); null when usable. */
export function marketUrlError(raw: string): string | null {
  const v = raw.trim();
  if (!v) return SAY().urlEmpty;
  if (!URL.canParse(v)) return SAY().urlPartial;
  const u = new URL(v);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return SAY().urlScheme;
  if (u.username || u.password) return SAY().urlSecret;
  return null;
}

export type InstalledStatus = "revoked" | "disabled" | "update" | "edited" | "current";
const STATUS_TONE: Record<InstalledStatus, "danger" | "warning" | "neutral" | "success"> = { revoked: "danger", disabled: "neutral", update: "warning", edited: "warning", current: "success" };
/** Every status of a hired agent, most urgent first; "Up to date" only when there is no update and no revocation. */
export function installedStatuses(i: { revoked: unknown; disabled: boolean; update: boolean; edited: boolean }) {
  const s: InstalledStatus[] = [];
  if (i.revoked) s.push("revoked");
  if (i.disabled) s.push("disabled");
  if (i.update) s.push("update");
  if (i.edited) s.push("edited");
  if (!i.update && !i.revoked) s.push("current");
  return s.map((id) => ({ id, label: SAY().status[id], tone: STATUS_TONE[id] }));
}

/** "12 agents" / "50+ agents" / null when unknown. */
export const agentCountText = (n: number | null, more: boolean): string | null => (n === null ? null : SAY().agentCount(n, more));

/** Category chips: those seen in the loaded cards plus the one selected (it may have no card on this page). */
export const categoriesOf = (items: readonly { category: string }[], selected: string): string[] => [...new Set([...items.map((c) => c.category), ...(selected ? [selected] : [])])].sort();

/** `author/slug` of an id as two encoded path segments. */
export const agentApiPath = (id: string): string => `${MARKET_API}/agents/${id.split("/").map(encodeURIComponent).join("/")}`;

/** Why Hire is unavailable: the market revoked the whole agent or its latest version (the one Hire copies); null when it is hireable. */
export function hireBlockedReason(revoked: readonly { version: string | null; reason: string }[], latestVersion: string): string | null {
  const hit = revoked.find((r) => r.version === null || r.version === latestVersion);
  return hit ? SAY().blocked(hit.version, hit.reason) : null;
}

/** SVG polyline points (0..w by 0..h) of a daily series; empty when there is nothing to draw. */
export function sparkPoints(values: readonly number[], w: number, h: number): string {
  if (values.length < 2) return "";
  const max = Math.max(...values, 1);
  return values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`).join(" ");
}

/** The market a route names: `market` (name) first, then `host` (from a pack ref), else the first one. */
export const pickMarketView = <M extends { name: string; host: string }>(list: readonly M[], name: string | null, host: string | null): M | undefined =>
  list.find((m) => m.name === name) ?? (host ? list.find((m) => m.host === host) : undefined) ?? list[0];
