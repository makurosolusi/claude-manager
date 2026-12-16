import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { dbPath } from "../app.paths.ts";
import { loadState } from "../host/host.state.ts";
import { projectKey } from "./feedback.project.ts";
import { PROJECTS_MAX } from "./feedback.types.ts";

/** Folder names of every project claude-manager knows (host managers and recorded sessions), read-only. A failing source is skipped: masking still has the current project and the home name. */
export const knownProjectNames = (): string[] => knownProjectCwds().map((c) => basename(c));

/** Project keys of every project this machine knows, deduplicated (worktrees of one repo share a key) and capped; the inbox shows only these. */
export const knownProjectKeys = (): string[] => [...new Set(knownProjectCwds().map((c) => projectKey(c)))].slice(0, PROJECTS_MAX);

/** Folders of every project claude-manager knows (host managers and recorded sessions), read-only; same sources as above. */
export function knownProjectCwds(): string[] {
  const cwds = new Set<string>();
  try {
    for (const m of loadState().managers) cwds.add(m.cwd);
  } catch {
    // broken host state: `doctor` reports it; the other source and the caller's own project still apply
  }
  try {
    if (existsSync(dbPath())) {
      const db = new Database(dbPath(), { readonly: true });
      try {
        for (const r of db.query<{ c: string | null }, []>("SELECT DISTINCT project_cwd AS c FROM sessions").all()) if (r.c) cwds.add(r.c);
      } finally {
        db.close();
      }
    }
  } catch {
    // no sessions table yet or a locked file: same reasoning as above
  }
  return [...cwds];
}
