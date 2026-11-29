import type { Database } from "bun:sqlite";

/** What a session's own (non-worker) tool calls were: the owner's "look yourself, delegate the work" signal. */
export interface SelfWork { edit: number; shell: number; read: number; dispatch: number; other: number }

const KIND_TOOLS: Record<Exclude<keyof SelfWork, "other">, readonly string[]> = {
  edit: ["Edit", "Write", "MultiEdit", "NotebookEdit"],
  shell: ["Bash", "Monitor", "BashOutput"],
  read: ["Read", "Grep", "Glob", "WebFetch", "WebSearch"],
  dispatch: ["Agent", "Task", "SendMessage"],
};
const quote = (names: readonly string[]) => names.map((n) => `'${n}'`).join(",");
// Tool names are the constants above, never user input, so inlining them in the CASE is safe.
const KIND_CASE = `CASE ${Object.entries(KIND_TOOLS).map(([k, t]) => `WHEN name IN (${quote(t)}) THEN '${k}'`).join(" ")} ELSE 'other' END`;

const empty = (): SelfWork => ({ edit: 0, shell: 0, read: 0, dispatch: 0, other: 0 });

/** Own tool-call counts per session id (a manager id is its session id) in one grouped query; ids with no calls get zeros. */
export function selfWorkBySession(db: Database, ids: readonly string[]): Record<string, SelfWork> {
  const out: Record<string, SelfWork> = Object.fromEntries(ids.map((id) => [id, empty()]));
  if (ids.length === 0) return out;
  const rows = db
    .query(`SELECT session_id AS id, ${KIND_CASE} AS kind, COUNT(*) AS n FROM tool_calls WHERE agent_id IS NULL AND session_id IN (${ids.map(() => "?").join(",")}) GROUP BY session_id, kind`)
    .all(...ids) as { id: string; kind: keyof SelfWork; n: number }[];
  for (const r of rows) out[r.id]![r.kind] = r.n;
  return out;
}
