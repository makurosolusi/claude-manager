import type { PolicyResponse } from "../../server/policy.types.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import { migrateExtraPaths } from "../../policy/policy.extrapaths.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { plural } from "./format.ts";
import { rowForAgent } from "./policy.use.ts";
import { STATUS_LABEL } from "./policy.status.ts";

/** A row's `extraPaths` as PATCH takes it: null = never set, [] = explicitly none, "previous" = what the last save replaced. */
export type OutsideValue = string[] | null | "previous";

/** What the policy says about one agent's access outside the project, from `GET /api/policy` only. */
export interface OutsideView {
  row: string;
  on: boolean;
  /** How many globs the row has, also in privacy mode. */
  count: number;
  /** Globs as stored (`~/`, `/` or `**\/` anchored); empty when off, and in privacy mode (the server withholds them). */
  globs: string[];
  /** What Undo of a change sends. In privacy mode the value is unknown here, so it is "previous": the server puts it back. */
  stored: OutsideValue;
  /** False while the policy is not enforced: the globs are stored but nothing applies them yet. */
  applied: boolean;
  /** Why it is not applied, in words; null when it is. */
  notApplied: string | null;
}

/** Only agents with their own policy row have this setting; externals and unlisted roles use the shared unknown row. */
export function outsideView(policy: PolicyResponse | undefined, agent: Pick<AgentRow, "name" | "kind">): OutsideView | undefined {
  const row = rowForAgent(policy?.rows, agent);
  if (!policy || !row || row.kind === "unknown" || row.row !== agent.name) return undefined;
  const globs = row.extraPaths?.globs ?? [];
  const applied = policy.status === "enforced";
  const map = migrateExtraPaths(policy.config?.extraPaths); // the server reads an old steward default as none; so does Undo
  const stored = policy.globs_hidden ? "previous" : map && Object.hasOwn(map, row.row) ? [...map[row.row]!] : null;
  const count = row.extraPaths?.hidden ?? globs.length;
  return { row: row.row, on: count > 0, count, globs, stored, applied, notApplied: applied ? null : `Not applied: the policy is ${STATUS_LABEL[policy.status].toLowerCase()}, so workers ask for every tool.` };
}

/** "Off" or "On: 2 places". */
export const outsideLine = (count: number): string => (count ? `On: ${plural(count, "place")}` : "Off");

/** "Saved · steward: outside access is off", or what Undo put back. */
export function outsideSaved(row: string, value: OutsideValue, undone: boolean): string {
  const what = value === "previous" ? "back as it was" : value?.length ? `on for ${plural(value.length, "place")}` : "off";
  return `${undone ? "Undone" : "Saved"} · ${row}: outside access is ${what}`;
}

/** Label of the list badge and the matrix note. */
export const OUTSIDE_BADGE = "Outside access";
export const OUTSIDE_OFF_NOTE = "Outside the project: off";
/** The risk, as docs/policy.md states it. */
export const OUTSIDE_RISK = "This agent will read and edit files at these paths without asking its manager. Secrets, Claude Code settings, .git and claude-manager's own files stay blocked. Paths are matched by where they really lead, after symlinks are resolved.";
export const OUTSIDE_FORMAT = "One path per line. Each starts with ~/, / or **/. * matches one folder name, a trailing /** everything below.";
export const OUTSIDE_EMPTY = "Add at least one path, or leave outside access off.";

/** Lines of the editor as a glob list: trimmed, no blanks, no repeats. */
export const parseGlobs = (text: string): string[] => [...new Set(text.split("\n").map((l) => l.trim()).filter(Boolean))];

/** Sets one row's globs with `etag` as If-Match; resolves to the new etag. */
export const saveOutside = (row: string, globs: OutsideValue, etag: string): Promise<{ etag: string }> =>
  sendJson("PATCH", `/api/policy/rows/${encodeURIComponent(row)}`, { extraPaths: globs }, etag);

/** "Could not change outside access. <why>. <fix>." */
export function outsideError(err: unknown): string {
  const why = err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err);
  const fix = err instanceof ApiWriteError && err.status === 412 ? "Reload the page, then try again." : "Check the paths, then try again.";
  return `Could not change outside access. ${why.replace(/\.$/, "")}. ${fix}`;
}
