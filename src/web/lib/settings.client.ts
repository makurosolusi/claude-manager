import { useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";

// Client of GET/PUT /api/config (src/server/config.api.ts) and the read-only update check, for the Settings page.

export const CONFIG_PATH = "/api/config";
/** The update check (src/server/update.api.ts); one constant so a rename touches one line. */
export const UPDATE_CHECK_PATH = "/api/update";

/** One setting as GET /api/config shows it: the CLI's row plus what the page needs to draw a control. */
export interface ConfigRowView {
  key: string;
  value: unknown;
  default: unknown;
  type: string;
  allowed: string;
  summary: string;
  applies: string;
  values?: readonly string[];
  range?: readonly [number, number];
  nullable: boolean;
  ownerOnly: boolean;
  /** The value can hold a path or program and the request is not from this computer (or privacy mode is on): value and default are null. */
  hidden?: boolean;
  /** Why this page cannot change the row; absent = changeable (src/server/config.api.ts). */
  lock?: RowLock;
}
export type RowLock = "path" | "privacy" | "this-computer";
export interface ConfigView { settings: ConfigRowView[]; etag: string; local: boolean }
export interface UpdateView { current: string; latest: string | null; newer: boolean; url: string | null; error?: string }

export type SettingChange = { value: unknown } | { reset: true };

/** PUT /api/config with the etag the page loaded; a stale etag answers 412. */
export const putSetting = (key: string, change: SettingChange, etag: string) => sendJson<ConfigView>("PUT", CONFIG_PATH, { key, ...change }, etag);

export const useConfig = (tick: number) => useApi<ConfigView>(CONFIG_PATH, {}, tick);
export const useUpdateCheck = () => useApi<UpdateView>(UPDATE_CHECK_PATH);

/** A value as the text field shows it: a list one item per line, none as empty. */
export const draftOf = (row: Pick<ConfigRowView, "type" | "value">): string =>
  row.value === null || row.value === undefined ? "" : row.type === "list" && Array.isArray(row.value) ? row.value.join("\n") : String(row.value);

/** The text field's draft as the value to send, or why it cannot be sent. Empty means none for a nullable key. */
export function parseDraft(row: Pick<ConfigRowView, "key" | "type" | "range" | "nullable">, text: string): { value: unknown } | { error: string } {
  const t = text.trim();
  if (!t) return row.nullable ? { value: null } : row.type === "list" ? { value: [] } : { error: "Enter a value." };
  if (row.type === "list") return { value: t.split("\n").map((s) => s.trim()).filter(Boolean) };
  if (row.type !== "int" && row.type !== "number") return { value: t };
  const n = Number(t);
  if (!Number.isFinite(n) || (row.type === "int" && !Number.isInteger(n))) return { error: row.type === "int" ? "Enter a whole number." : "Enter a number." };
  if (row.range && (n < row.range[0] || n > row.range[1])) return { error: `Enter a number from ${row.range[0]} to ${row.range[1]}.` };
  return { value: n };
}

/** "Applies after a host restart." for anything that does not apply at once. */
export const appliesNote = (applies: string): string | null => (applies === "now" ? null : `Applies after ${applies === "next start" ? "the next start" : `a ${applies}`}.`);

/** Same value, compared by content (lists are arrays). */
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
