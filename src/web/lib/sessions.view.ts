import type { ModelShare, SessionListRow } from "../../server/dashboard.types.ts";
import { fmtModel, fmtPct } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { routed: (n: number, all: number) => `${n} of ${all} requests were routed to another model than asked.`, mix: (parts: string) => `Model mix: ${parts}.` },
  { routed: (n, all) => `${n} dari ${all} panggilan AI dialihkan ke model lain dari yang diminta.`, mix: (parts) => `Campuran model: ${parts}.` },
);

/** Share of the period's spend above which one session is flagged "unusually large". */
export const OUTLIER_SHARE = 0.25;
/** Fewest sessions in the period before any is flagged: with one or two, a big share is normal. */
export const OUTLIER_MIN_SESSIONS = 3;

/** `cost` as a share of `total` (0..1); 0 when the total is not positive. */
export const costShare = (cost: number, total: number): number => (total > 0 ? Math.min(1, Math.max(0, cost / total)) : 0);

/** True when a session's cost is more than OUTLIER_SHARE of the period's spend and the period has enough sessions to compare. */
export const isOutlier = (cost: number, total: number, sessions: number): boolean =>
  sessions >= OUTLIER_MIN_SESSIONS && costShare(cost, total) > OUTLIER_SHARE;

/** Tooltip of the model chip: each model's share of the requests, then how many were served by another model than asked. */
export function mixNote(mix: readonly ModelShare[], requests: number, rerouted: number): string {
  const total = requests || mix.reduce((n, m) => n + m.requests, 0);
  const parts = mix.map((m) => `${fmtModel(m.model)} ${fmtPct(total ? m.requests / total : 0)}`);
  const routed = rerouted > 0 ? SAY().routed(rerouted, requests) : "";
  return [parts.length > 1 ? SAY().mix(parts.join(" · ")) : "", routed].filter(Boolean).join(" ");
}

/** Next row index for j (down) / k (up), clamped to the list; from no row, j starts at the top and k at the bottom. */
export function stepRow(count: number, at: number, key: "j" | "k"): number {
  if (count === 0) return -1;
  if (at < 0) return key === "j" ? 0 : count - 1;
  return Math.min(count - 1, Math.max(0, at + (key === "j" ? 1 : -1)));
}

const CSV_COLUMNS = ["id", "title", "project", "role", "model", "requests", "input", "output", "cache_read", "cache_write", "cost_usd", "first_ts", "last_ts", "archived"] as const;

/** One CSV field: quoted when it holds a comma, quote or line break; a leading = + - @ tab or CR is prefixed with ' so spreadsheets never run it as a formula (OWASP CSV injection). */
function field(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** The rows as CSV (header first, CRLF line ends), from the data already on the page. */
export function sessionsCsv(rows: readonly SessionListRow[]): string {
  const lines = rows.map((r) => [r.id, r.title, r.project_cwd, r.main_agent ?? "main", r.model, r.requests, r.input, r.output, r.cache_read, r.cache_write, r.cost_usd, r.first_ts, r.last_ts, r.archived].map(field).join(","));
  return [CSV_COLUMNS.join(","), ...lines].join("\r\n");
}

/** Saves `text` as a file through a temporary link. */
export function saveText(text: string, name: string, type = "text/csv"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}
