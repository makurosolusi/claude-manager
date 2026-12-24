import type { Database } from "bun:sqlite";
import { isHidden } from "../projects/projects.hidden.ts";
import type { ProjectPlace } from "../tasks/requests.types.ts";

// Which stored project keys are one project (docs/plans/journey-pages-build.md). Reads the task database only, never the disk.

export interface ProjectScope { keys: string[]; place: ProjectPlace }

/**
 * The projects the database knows. macOS and Windows folders do not differ by letter case, so two spellings of one key are one
 * project there. `all` leaves out hidden projects; a `project` read names its one project, hidden or not.
 */
export function projectScopes(db: Database, a: { project?: string; all?: true }, hidden: readonly string[], platform: string = process.platform): ProjectScope[] {
  const fold = platform === "darwin" || platform === "win32" ? (s: string) => s.toLowerCase() : (s: string) => s;
  const wanted = a.project === undefined ? null : fold(a.project);
  const found = new Map<string, { keys: Set<string>; cwds: Set<string> }>();
  for (const r of db.query<{ project: string; cwd: string }, []>("SELECT project, cwd FROM tasks UNION SELECT project, cwd FROM task_inbox").all()) {
    const id = fold(r.project);
    if (wanted !== null && id !== wanted) continue;
    let hit = found.get(id);
    if (!hit) found.set(id, (hit = { keys: new Set(), cwds: new Set() }));
    hit.keys.add(r.project);
    hit.cwds.add(r.cwd);
  }
  const scopes = [...found.values()].map(({ keys, cwds }): ProjectScope => {
    const sorted = [...cwds].sort();
    const root = sorted.find((c) => keys.has(c.replace(/[^a-zA-Z0-9]/g, "-"))) ?? sorted[0]!;
    return { keys: [...keys], place: { root, name: root.split(/[\\/]/).filter(Boolean).at(-1) ?? root } };
  });
  if (!a.all) return scopes;
  const gone = hidden.map(fold);
  return scopes.filter((s) => !isHidden(fold(s.place.root), gone, platform));
}
