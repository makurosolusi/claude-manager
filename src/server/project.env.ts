import { homedir, tmpdir } from "node:os";
import { realPath } from "../storage/path.real.ts";
import type { Page, ProjectRow } from "./dashboard.types.ts";
import { privatePath } from "./privacy.state.ts";
import { refineProject } from "../projects/projects.classify.ts";
import { describeProject, type PathEnv } from "./project.path.ts";

/** Well-known temp roots beyond os.tmpdir(); /var/folders is macOS's per-user temp area. */
const OS_TMP_DIRS = ["/tmp", "/private/tmp"];
const MACOS_TMP_DIRS = ["/private/var/folders", "/var/folders"];

function realOrSame(p: string): string {
  try {
    return realPath(p);
  } catch {
    return p; // tmpdir missing: classify by the unresolved name
  }
}

/** Home and temp dirs of this machine, read per call so a changed HOME (tests, demo) is honoured; cheap, once per request. */
export function pathEnv(): PathEnv {
  const t = tmpdir();
  const tmpDirs = [t, realOrSame(t), ...OS_TMP_DIRS, ...(process.platform === "darwin" ? MACOS_TMP_DIRS : [])];
  return { home: process.env.HOME || homedir(), tmpDirs }; // HOME first, as app.paths does: Bun's homedir() ignores a HOME changed at runtime
}

/** Adds path_display/name/parent/kind/repo to usage rows; pure string work per row. Privacy mode shows `[path]` outside HOME. */
export function withProjectPaths(page: Page<Omit<ProjectRow, "path_display" | "name" | "parent" | "kind" | "repo">>): Page<ProjectRow> {
  const env = pathEnv();
  return {
    ...page,
    items: page.items.map((r) => {
      const p = refineProject(r.project, describeProject(r.project, env), env.home);
      return { ...r, ...p, project: privatePath(r.project), path_display: privatePath(p.path_display), parent: privatePath(p.parent), repo: p.repo === null ? null : privatePath(p.repo) };
    }),
  };
}
