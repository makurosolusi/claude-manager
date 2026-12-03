export const MARKET_PATH = "/market";
export const MARKET_API = "/api/market";
export const MARKET_TABS = [{ id: "browse", label: "Browse" }, { id: "divisions", label: "Divisions" }, { id: "installed", label: "Installed" }, { id: "markets", label: "Markets" }] as const;
export type MarketTab = (typeof MARKET_TABS)[number]["id"];
export const MARKET_SORTS = [{ id: "downloads", label: "Popular" }, { id: "updated", label: "Recently updated" }, { id: "rating", label: "Top rated" }] as const;
export const DETAIL_TABS = [{ id: "overview", label: "Overview" }, { id: "permissions", label: "Permissions" }, { id: "versions", label: "Versions" }, { id: "reviews", label: "Reviews" }] as const;
export type DetailTab = (typeof DETAIL_TABS)[number]["id"];
export const detailTabOf = (v: string | null): DetailTab => DETAIL_TABS.find((t) => t.id === v)?.id ?? "overview";
/** Tools that can run commands, write files or reach the network; same set as the plugin hire preview. */
const HIGH_RISK = ["Bash", "Write", "Edit", "WebFetch"];
/** What a tool lets an agent do, for the Permissions tab; unknown tools get a generic line. */
const TOOL_TEXT: Record<string, string> = {
  Bash: "Runs shell commands on your machine, with your user's rights.",
  Write: "Creates or overwrites files.",
  Edit: "Changes existing files.",
  NotebookEdit: "Changes Jupyter notebooks.",
  WebFetch: "Fetches web pages: can reach the network and send data out.",
  WebSearch: "Searches the web.",
  Read: "Reads files.",
  Grep: "Searches file contents.",
  Glob: "Lists files by pattern.",
  TodoWrite: "Keeps its own task list.",
  Task: "Starts other agents.",
};

export const isMarketTab = (v: string | null): v is MarketTab => MARKET_TABS.some((t) => t.id === v);
export const toolRiskOf = (name: string): { name: string; risk: "high" | "normal" } => ({ name, risk: HIGH_RISK.includes(name) || name.startsWith("mcp__") ? "high" : "normal" });
/** One line on what `tool` allows; MCP tools name their server. */
export function toolText(tool: string): string {
  if (tool.startsWith("mcp__")) return `Calls the MCP server "${tool.split("__")[1] ?? ""}": what it can reach depends on that server.`;
  return TOOL_TEXT[tool] ?? "A Claude Code tool; check its documentation for what it can reach.";
}

/** Why an address cannot be a market, mirroring the server's rule (https, or http on this machine); null when usable. */
export function marketUrlError(raw: string): string | null {
  const v = raw.trim();
  if (!v) return "Enter the market's address.";
  if (!URL.canParse(v)) return "Enter a full address, such as https://market.example.com.";
  const u = new URL(v);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return "Use https:// (http:// only works for localhost).";
  if (u.username || u.password) return "Leave the user name and password out of the address.";
  return null;
}

export type InstalledStatus = "revoked" | "disabled" | "update" | "edited" | "current";
const STATUS_LABEL: Record<InstalledStatus, { label: string; tone: "danger" | "warning" | "neutral" | "success" }> = {
  revoked: { label: "Revoked", tone: "danger" }, disabled: { label: "Disabled", tone: "neutral" }, update: { label: "Update available", tone: "warning" },
  edited: { label: "Edited", tone: "warning" }, current: { label: "Up to date", tone: "success" },
};
/** Every status of a hired agent, most urgent first; "Up to date" only when there is no update and no revocation. */
export function installedStatuses(i: { revoked: unknown; disabled: boolean; update: boolean; edited: boolean }) {
  const s: InstalledStatus[] = [];
  if (i.revoked) s.push("revoked");
  if (i.disabled) s.push("disabled");
  if (i.update) s.push("update");
  if (i.edited) s.push("edited");
  if (!i.update && !i.revoked) s.push("current");
  return s.map((id) => ({ id, ...STATUS_LABEL[id] }));
}

/** "12 agents" / "50+ agents" / null when unknown. */
export const agentCountText = (n: number | null, more: boolean): string | null => (n === null ? null : `${n}${more ? "+" : ""} agent${n === 1 && !more ? "" : "s"}`);

/** Category chips: those seen in the loaded cards plus the one selected (it may have no card on this page). */
export const categoriesOf = (items: readonly { category: string }[], selected: string): string[] => [...new Set([...items.map((c) => c.category), ...(selected ? [selected] : [])])].sort();

/** `author/slug` of an id as two encoded path segments. */
export const agentApiPath = (id: string): string => `${MARKET_API}/agents/${id.split("/").map(encodeURIComponent).join("/")}`;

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

/** The market a route names: `market` (name) first, then `host` (from a pack ref), else the first one. */
export const pickMarketView = <M extends { name: string; host: string }>(list: readonly M[], name: string | null, host: string | null): M | undefined =>
  list.find((m) => m.name === name) ?? (host ? list.find((m) => m.host === host) : undefined) ?? list[0];
