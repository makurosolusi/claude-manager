import type { Database } from "bun:sqlite";
import type { Config } from "../config/config.store.ts";
import { projectLabel } from "../host/session.name.ts";
import { isPrivate, privateList } from "../projects/projects.private.ts";
import { privatePath } from "../server/privacy.state.ts";
import { toolProject } from "../toolbox/toolbox.host.checks.ts";
import { warnOnce } from "./tools.toolbox.files.ts";

/**
 * The history names a project as "<folder>-<hash>". It is shown by folder name, and as "" when it is private or hidden,
 * or could be: an id no recorded session explains, while the owner keeps some projects private.
 */
export function projectNamer(db: Database, config: Config): (id: string) => string {
  const known = new Map<string, string>();
  const cwds = db.query<{ cwd: string }, []>("SELECT DISTINCT project_cwd AS cwd FROM sessions WHERE project_cwd IS NOT NULL").all();
  const listed = [...privateList(config), ...(config.hiddenProjects ?? [])];
  for (const cwd of [...cwds.map((r) => r.cwd), ...listed]) {
    try {
      const id = toolProject(cwd);
      // One private folder of a project (they share an id) hides its name.
      if (isPrivate(cwd, config)) known.set(id, "");
      else if (!known.has(id)) known.set(id, projectLabel(privatePath(id.replace(/-[0-9a-f]{8}$/, ""))));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") warnOnce(`tools: naming a project of the toolbox: ${(err as Error).message}`);
    }
  }
  return (id) => known.get(id) ?? (listed.length ? "" : id.replace(/-[0-9a-f]{8}$/, ""));
}
