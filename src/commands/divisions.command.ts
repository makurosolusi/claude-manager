import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { applyConfig, type ConfigBuild } from "../config/config.apply.ts";
import { DEFAULT_DIVISION_ID, divisionAgentName, ROSTER_MAX, ROSTER_WARN } from "../config/config.divisions.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { callerOf, withOwnerYes } from "../control/control.caller.ts";
import { addDivision, assignAgents, defaultRoster, removeDivision, setProjectDefault, unassignAgents, updateDivision } from "../divisions/divisions.service.ts";
import { runBrief } from "../divisions/divisions.brief.ts";
import { DIVISION_TEMPLATES } from "../divisions/divisions.templates.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { readText } from "../install/install.target.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager divisions [subcommand]

  divisions [list]                            List divisions, rosters and project defaults
  divisions --brief [<name>]                  One line per division (* = this project's); with a name, switch to it.
                                              What the /division command in Claude Code runs; always exits 0
  divisions add <name> [--template <t>] [--purpose <text>] [--rules <text>] [--scope <text>]
                                              Create a division from a starter template or blank (its manager runs as <name>-manager)
  divisions edit <name> [--purpose <text>] [--rules <text>] [--scope <text>]
                                              Change a division (empty text clears it)
  divisions rm <name>                         Delete a division and its manager file
  divisions assign <name> <agent>             Add a pool agent or built-in (Explore...) to the roster ("default" too); several names are allowed
  divisions unassign <name> <agent>           Remove an agent from the roster; several names are allowed
  divisions default <name> [--project <dir>] [--force]
                                              Division used when a manager starts in that project (default: this directory);
                                              also sets "agent" in <dir>/.claude/settings.local.json, so plain \`claude\` there
                                              starts as its manager. --force replaces an "agent" you set yourself (backup kept)

Roster limits: warning above ${ROSTER_WARN} agents, refused above ${ROSTER_MAX}. Start one with: claude-manager run --division <name>
Templates: ${DIVISION_TEMPLATES.map((t) => t.id).join(", ")}`;

async function save(build: ConfigBuild, message: string, opts: { forceAgentSetting?: boolean } = {}): Promise<number> {
  const caller = callerOf();
  const { applied } = await withOwnerYes(caller, undefined, () => applyConfig(build, { caller, ...opts }));
  console.log(`${message}; re-applied ${applied} install(s)`);
  return 0;
}

function list(config: Config): void {
  const team = defaultRoster(config);
  console.log(`${DEFAULT_DIVISION_ID}  Default  ${team.length} agents  agent: manager`);
  console.log(`  roster: ${team.join(", ") || "(empty)"}`);
  for (const d of config.divisions?.list ?? []) {
    const note = d.roster.length > ROSTER_WARN ? "  [over the warning limit]" : "";
    console.log(`${d.id}  ${d.name}  ${d.roster.length}/${ROSTER_MAX} agents  agent: ${divisionAgentName(d.id)}${note}`);
    console.log(`  roster: ${d.roster.join(", ") || "(empty)"}`);
  }
  for (const [path, id] of Object.entries(config.divisions?.projectDefaults ?? {})) console.log(`default for ${path}: ${id}`);
}

/** Division manager files still on disk after a delete: edited by hand, so install kept them. */
async function keptFiles(id: string): Promise<string[]> {
  const kept: string[] = [];
  for (const rec of Object.values((await loadManifest()).installs)) {
    const path = join(rec.agentsDir, `${divisionAgentName(id)}.md`);
    if ((await readText(path)) !== undefined) kept.push(path);
  }
  return kept;
}

const TEXT_OPTIONS = { purpose: { type: "string" }, rules: { type: "string" }, scope: { type: "string" } } as const;

export const divisionsCommand: Command = {
  name: "divisions",
  summary: "Split the team into divisions, each with its own manager and roster",
  usage: USAGE,
  async run(args) {
    const [sub, id, ...rest] = args;
    if (sub === "--brief") return runBrief(args.slice(1));
    if (!sub || sub === "list") {
      list(await loadConfig());
      return 0;
    }
    if (!id) throw usageError(`divisions ${sub}`, "missing division id", USAGE);
    switch (sub) {
      case "add": {
        const { values } = parseArgs({ args: rest, options: { template: { type: "string" }, ...TEXT_OPTIONS } });
        let note: string[] = [];
        const code = await save((c) => {
          const out = addDivision(c, { id, ...values });
          note = [...(out.warning ? [`warning: ${out.warning}`] : []), ...(out.missing.length ? [`hire to fill: ${out.missing.join(", ")}`] : [])];
          return out.config;
        }, `added division ${id}`);
        for (const line of note) console.log(line);
        return code;
      }
      case "edit": {
        const { values } = parseArgs({ args: rest, options: TEXT_OPTIONS });
        return save((c) => updateDivision(c, id, values), `updated division ${id}`);
      }
      case "rm": {
        const code = await save((c) => removeDivision(c, id), `removed division ${id}`);
        for (const path of await keptFiles(id)) console.log(`kept ${path}: edited by hand, delete it yourself if unwanted`);
        return code;
      }
      case "assign":
      case "unassign": {
        if (!rest.length) throw usageError(`divisions ${sub}`, "missing agent names", USAGE);
        let warning: string | undefined;
        const code = await save((c) => {
          if (sub === "unassign") return unassignAgents(c, id, rest);
          const out = assignAgents(c, id, rest);
          warning = out.warning;
          return out.config;
        }, `${sub}ed ${rest.join(", ")} in ${id}`);
        if (warning) console.log(`warning: ${warning}`);
        return code;
      }
      case "default": {
        const { values } = parseArgs({ args: rest, options: { project: { type: "string" }, force: { type: "boolean", default: false } } });
        const project = resolve(values.project ?? process.cwd());
        const code = await save((c) => setProjectDefault(c, id, project), `${id} is now the default division for ${project}`, { forceAgentSetting: values.force });
        // A project default is not a switch: a running session keeps its manager until /restart.
        console.log(`Sessions you start there from now on run as ${divisionAgentName(id)}. A session already running there switches when you type /restart in it (not if it was started with --agent).`);
        return code;
      }
      default:
        throw usageError("divisions", `unknown subcommand "${sub}"`, USAGE);
    }
  },
};

