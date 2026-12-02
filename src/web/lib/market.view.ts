import { withQuery } from "./api.client.ts";

export const MARKET_PATH = "/market";
export const MARKET_API = "/api/market";
export const MARKET_TABS = [{ id: "browse", label: "Browse" }, { id: "installed", label: "Installed" }, { id: "markets", label: "Markets" }] as const;
export type MarketTab = (typeof MARKET_TABS)[number]["id"];
export const MARKET_SORTS = [{ id: "downloads", label: "Most downloads" }, { id: "updated", label: "Recently updated" }, { id: "rating", label: "Best rated" }] as const;
/** Tools that can run commands, write files or reach the network; same set as the plugin hire preview. */
const HIGH_RISK = ["Bash", "Write", "Edit", "WebFetch"];

export const isMarketTab = (v: string | null): v is MarketTab => MARKET_TABS.some((t) => t.id === v);
export const toolRiskOf = (name: string): { name: string; risk: "high" | "normal" } => ({ name, risk: HIGH_RISK.includes(name) || name.startsWith("mcp__") ? "high" : "normal" });
/** `author/slug` of an id as two encoded path segments. */
export const agentApiPath = (id: string): string => `${MARKET_API}/agents/${id.split("/").map(encodeURIComponent).join("/")}`;
export const catalogueUrl = (q: Record<string, string | undefined>) => withQuery(`${MARKET_API}/agents`, q);

/** Why Hire is unavailable: the market revoked the whole agent or its latest version (the one Hire copies); null when it is hireable. */
export function hireBlockedReason(revoked: readonly { version: string | null; reason: string }[], latestVersion: string): string | null {
  const hit = revoked.find((r) => r.version === null || r.version === latestVersion);
  return hit ? `Can't hire: ${hit.version ? `version ${hit.version}` : "this agent"} was revoked by the market${hit.reason ? ` (${hit.reason})` : ""}.` : null;
}

/** SVG polyline points (0..w by 0..h) of a daily series; empty when there is nothing to draw. */
export function sparkPoints(values: readonly number[], w: number, h: number): string {
  if (values.length < 2) return "";
  const max = Math.max(...values, 1);
  return values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`).join(" ");
}
