import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { openDb } from "../db/db.schema.ts";
import { projectsPage } from "../db/dashboard.repository.ts";
import { hiddenBuild } from "../projects/projects.hidden.ts";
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

const USAGE = `Usage: claude-manager projects <list|hide|unhide> [options]

  projects list              Projects with recorded usage, hidden ones left out
  projects list --hidden     The hidden list (what the dashboard Projects page hides)
  projects hide <path...>    Hide a project and everything under it
  projects unhide <path...>  Show it again (a path under a hidden parent stays hidden)

Paths may be absolute, relative to the current directory, or start with ~.
Hiding only changes what the dashboard lists; no usage data is deleted.

Example:
  claude-manager projects hide ~/old-work /tmp`;

export const projectsCommand: Command = {
  name: "projects",
  summary: "Hide or unhide projects in the dashboard",
  usage: USAGE,
  async run(args) {
    const { values, positionals } = parseArgs({ args, options: { hidden: { type: "boolean", default: false } }, allowPositionals: true });
    const [sub, ...paths] = positionals;
    if (sub === "list") {
      const { hiddenProjects = [] } = await loadConfig();
      if (values.hidden) printHidden(hiddenProjects);
      else listVisible(hiddenProjects);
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
