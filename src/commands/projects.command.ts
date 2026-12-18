import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { openDb } from "../db/db.schema.ts";
import { projectsPage } from "../db/dashboard.repository.ts";
import { realPath } from "../storage/path.real.ts";
import { jsonErrors } from "../control/control.cli.ts";
import { addOpenedFolder } from "../claude/projects.opened.ts";
import { rootProblem } from "../server/workspace.path.ts";
import { cleanKnownProjects } from "../projects/projects.clean.run.ts";
import { cleanSummary } from "../projects/projects.clean.ts";
import { hiddenBuild } from "../projects/projects.hidden.ts";
import { privateBuild } from "../projects/projects.private.ts";
import { callerOf, withOwnerYes } from "../control/control.caller.ts";
import { resolve } from "node:path";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

/** Rows `projects list` prints before it tells you to use the dashboard (Projects page) for the rest. */
const LIST_LIMIT = 200;

/** `~`, `~/x` and relative paths to an absolute path; normalizing and validating happens in hiddenBuild. */
function absolute(raw: string): string {
  if (raw === "~" || raw.startsWith("~/")) return resolve(process.env.HOME || homedir(), raw.slice(2)); // HOME first: Bun's homedir() ignores a HOME changed at runtime
  return resolve(process.cwd(), raw);
}

function printHidden(hidden: readonly string[]): void {
  console.log(hidden.length ? hidden.join("\n") : "(no hidden projects)");
}

function listVisible(hidden: string[]): void {
  const db = openDb();
  try {
    const page = projectsPage(db, { since: new Date(0).toISOString() }, { page: 1, pageSize: LIST_LIMIT }, hidden, "exclude");
    for (const p of page.items) console.log(p.project);
    if (page.total > page.items.length) console.log(`... and ${page.total - page.items.length} more (see the dashboard)`);
    if (page.hidden_count) console.log(`(${page.hidden_count} hidden; run "claude-manager projects list --hidden")`);
  } finally {
    db.close();
  }
}

/** `projects add`: validates the folder, saves it for the Workspace and prints it. */
async function add(raw: string | undefined, extra: number, json: boolean): Promise<number> {
  if (!raw || extra) throw usageError("projects add", raw ? "expects one path" : "missing path", USAGE);
  const path = absolute(raw);
  const problem = rootProblem(path);
  if (problem) throw new CliError(`projects add: ${path}: ${problem}`, 1, "invalid");
  const real = realPath(path);
  const openedAt = addOpenedFolder(real);
  console.log(json ? JSON.stringify({ ok: true, path: real, openedAt }) : real);
  return 0;
}

const USAGE = `Usage: claude-manager projects <list|hide|unhide|private|public|add|clean> [options]

  projects list              Projects with recorded usage, hidden ones left out
  projects list --hidden     The hidden list (what the dashboard Projects page hides)
  projects hide <path...>    Hide a project and everything under it
  projects unhide <path...>  Show it again (a path under a hidden parent stays hidden)
  projects private <path...>  Keep a project out of the global brain (device map, recall, summarizer); hidden ones count too
  projects public <path...>   Undo that (the owner only; an agent is refused)
  projects add <dir> [--json]   Add a folder to the Workspace (not "/", not your home folder)
  projects clean [--dry-run]    Prune dead worktree records and remove worktrees that are clean, merged and idle for
                                over 3 days (plain git, never forced; the merged branch goes too). Dirty or unmerged
                                ones are never touched. Only repos of your project list.

Paths may be absolute, relative to the current directory, or start with ~.
Hiding only changes what the dashboard lists; no usage data is deleted.

Example:
  claude-manager projects hide ~/old-work /tmp`;

export const projectsCommand: Command = {
  name: "projects",
  summary: "Hide or unhide projects in the dashboard",
  usage: USAGE,
  async run(args) {
    const { values, positionals } = parseArgs({ args, options: { hidden: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, json: { type: "boolean", default: false } }, allowPositionals: true });
    const [sub, ...paths] = positionals;
    if (sub === "add") return jsonErrors(values.json, (t) => console.log(t), () => add(paths[0], paths.length - 1, values.json));
    if (sub === "clean") {
      const r = await cleanKnownProjects({ dryRun: values["dry-run"] });
      console.log(values.json ? JSON.stringify(r, null, 2) : [cleanSummary(r) || "Nothing to clean.", ...r.removed.map((w) => `  ${w}`)].join("\n"));
      return 0;
    }
    if (sub === "list") {
      const { hiddenProjects = [] } = await loadConfig();
      if (values.hidden) printHidden(hiddenProjects);
      else listVisible(hiddenProjects);
      return 0;
    }
    if (sub === "private" || sub === "public") {
      if (!paths.length) throw usageError(`projects ${sub}`, "missing paths", USAGE);
      const abs = paths.map(absolute);
      const caller = callerOf(); // an agent may mark private; making public needs the owner (policy.owner.ts)
      const { config } = await withOwnerYes(caller, undefined, () => applyConfig(sub === "private" ? privateBuild(abs) : privateBuild([], abs), { skipUnchanged: true, caller }));
      console.log(config.privateProjects?.length ? config.privateProjects.join("\n") : "(no private projects)");
      return 0;
    }
    if (sub !== "hide" && sub !== "unhide") throw usageError("projects", sub ? `unknown subcommand "${sub}"` : "missing subcommand", USAGE);
    if (values.hidden) throw new CliError(`projects ${sub}: --hidden only applies to "projects list"`);
    if (!paths.length) throw usageError(`projects ${sub}`, "missing paths", USAGE);
    const abs = paths.map(absolute);
    const { config } = await applyConfig(sub === "hide" ? hiddenBuild(abs) : hiddenBuild([], abs), { skipUnchanged: true });
    printHidden(config.hiddenProjects ?? []);
    return 0;
  },
};
