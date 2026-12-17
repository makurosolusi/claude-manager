import { waitingText, type WaitingOn } from "../host/waiting.on.ts";
import type { StatusLineView } from "../statusline/statusline.status.ts";

// Plain-text answers of operations without --json; --json always prints the result as it is.

type Row = Record<string, unknown>;
const MODE_TEXT = { standard: "Standard", minimal: "Minimal", off: "Off" } as const;
const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const isScalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
const columns = (rows: string[][]) => rows.map((r) => r.map((c, i) => c.padEnd(Math.max(...rows.map((x) => (x[i] ?? "").length)))).join("  ").trimEnd()).join("\n");

/** The status line as `statusline status` prints it; `use` answers with the same view. */
export function statusLineText(result: unknown): string {
  const v = result as StatusLineView;
  return [
    `Status line: ${MODE_TEXT[v.mode]}`,
    ...(v.state === "yours" ? ["Your own status line is kept. Use ours instead: claude-manager statusline use standard"] : []),
    ...v.notes,
  ].join("\n");
}

/** One line per agent: name, kind, model and whether it is on. */
export function agentsListText(result: unknown): string {
  const { items, warnings } = result as { items?: Row[]; warnings?: unknown[] };
  const rows = (items ?? []).map((a) => {
    const tools = Array.isArray(a.tools) ? `${a.tools.length} tools` : "all tools";
    return [String(a.name), String(a.kind), `${a.tier} (${a.alias ?? a.model_id ?? "default"})`, String(a.status), tools];
  });
  return [rows.length ? columns(rows) : "No agents.", ...(warnings ?? []).map((w) => `warning: ${typeof w === "string" ? w : JSON.stringify(w)}`)].join("\n");
}

const APPS_SHOWN = 10;
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const size = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.round(b / MB)} MB`);

/** The memory advisor as `machine apps` prints it: the top apps, each with its size, idle time and whether closing it is suggested or why it is protected. Nothing is closed. */
export function appsText(result: unknown): string {
  const v = result as { supported?: boolean; apps?: Row[]; availableBytes?: number; error?: string; privacy?: boolean };
  if (v.privacy) return "Hidden: privacy mode is on.";
  if (v.supported === false) return "Not available on this system (macOS only).";
  if (v.error) return v.error;
  const apps = v.apps ?? [];
  const rows = apps.slice(0, APPS_SHOWN).map((a) => {
    const idle = typeof a.idleMin === "number" ? `idle ${a.idleMin >= 60 ? `${Math.floor(a.idleMin / 60)}h` : `${a.idleMin}m`}` : "idle ?";
    const s = a.suggest as { why?: string } | null;
    const verdict = s ? `suggested to close: ${s.why ?? ""}` : a.protected ? `protected: ${String(a.protected)}` : "";
    return [String(a.name), size(Number(a.memBytes)), idle, verdict];
  });
  return [`Memory available: ${size(Number(v.availableBytes ?? 0))}. Nothing here is closed; the owner decides.`, rows.length ? columns(rows) : "No apps listed."].join("\n");
}

/** One line per manager and per live session outside the host; a waiting manager's line ends with what it waits on. */
export function managersListText(result: unknown, now = Date.now()): string {
  const r = result as { managers?: Row[]; others?: Row[]; max?: number; hostDown?: boolean; error?: string; hostStoppedByOwner?: boolean };
  if (r.hostDown) return `${r.error ?? "The claude-manager host is not running."}\nStart it: claude-manager host start`;
  const managers = r.managers ?? [];
  // The permanent "<machine> · <folder>" label, as a column once any manager has one (an older host sends none).
  const labelled = managers.some((m) => m.label);
  const lines = managers.map((m) => {
    const why = waitingText(m.waitingOn as WaitingOn | null | undefined, now);
    return [String(m.id).slice(0, 8), ...(labelled ? [String(m.label ?? "-")] : []), String(m.agent), String(m.status), String(m.mode), String(m.cwd), ...(why ? [why] : [])];
  });
  const others = (r.others ?? []).length;
  return [
    managers.length ? columns(lines) : "No managers.",
    ...(others ? [`${others} other live session(s) not owned by the host: claude-manager managers outside`] : []),
    ...(r.hostStoppedByOwner ? ["The host was stopped by you; start it: claude-manager host start"] : []),
  ].join("\n");
}

/** `managers show`: since when it is suspended and what the manager waits on (when it does), then the usual key: value lines. */
export function managersShowText(result: unknown, now = Date.now()): string {
  const m = (result as { manager?: { waitingOn?: WaitingOn | null; suspendedSince?: string | null; exit?: { reason?: string } | null } }).manager;
  const suspended = m?.suspendedSince ? `Suspended since ${m.suspendedSince}${m.exit?.reason ? ` (${m.exit.reason})` : ""}` : null;
  return [suspended, waitingText(m?.waitingOn, now), plainText(result)].filter(Boolean).join("\n");
}

/** One line per outside session: short id, status, project, folder, "title" and the SendMessage peer address when known. */
export function outsideListText(result: unknown): string {
  const items = (result as { items?: Row[] }).items ?? [];
  const lines = items.map((o) => {
    const cwd = typeof o.cwd === "string" ? o.cwd : "";
    return [String(o.sessionId).slice(0, 8), String(o.status), cwd.split("/").filter(Boolean).at(-1) ?? "-", cwd || "-", typeof o.title === "string" ? `"${o.title}"` : "", typeof o.peer === "string" ? `peer=${o.peer}` : ""];
  });
  return lines.length ? columns(lines) : "No live sessions outside the host.";
}

const value = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
const summary = (row: Row) => nonEmpty(row) || value(row);
const nonEmpty = (row: Row) => Object.entries(row).filter(([, v]) => isScalar(v) && v !== null).slice(0, 6).map(([k, v]) => `${k}=${value(v)}`).join(" ");

/** Any other result as short `key: value` lines (lists as one line per item); nothing is printed as JSON braces. */
export function plainText(result: unknown): string {
  if (result === null || result === undefined) return "Done.";
  if (isScalar(result)) return String(result);
  if (Array.isArray(result)) return result.length ? result.map((x) => (isRow(x) ? summary(x) : value(x))).join("\n") : "Nothing found.";
  return Object.entries(result as Row).flatMap(([k, v]): string[] => {
    if (isScalar(v)) return [`${k}: ${v}`];
    if (Array.isArray(v)) return [`${k}: ${v.length}`, ...v.slice(0, 20).map((x) => `  ${isRow(x) ? summary(x) : value(x)}`)];
    return [`${k}: ${summary(v as Row)}`];
  }).join("\n");
}
