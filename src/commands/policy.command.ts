import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { skippedPresets } from "../install/install.manifest.ts";
import { isPresetName, PRESET_NAMES } from "../policy/policy.presets.ts";
import { applyPreset, disablePolicy, enablePolicy, setCell, setExtraPaths, setHandbackGuard, setMainUsesAgentRow, setWorkersAskManager } from "../policy/policy.service.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { auditPolicy } from "./policy.command.audit.ts";
import { DEV_HOOK_OPTION, gitRoot, runPolicyChange } from "./policy.command.apply.ts";
import { showPolicy } from "./policy.command.show.ts";

const USAGE = `Usage: claude-manager policy <subcommand>

  policy show [--json]                 Status, target settings file, hook state and the matrix
  policy apply <${PRESET_NAMES.join("|")}> [--scope user|project] [--accept-edits] [--dry-run] [--yes] [--dev-hook]
                                       Write the preset (resets overrides). Prompts on a terminal;
                                       without a terminal --yes is required.
                                       --dev-hook: development only, allow a hook that runs from a source checkout
  policy set <row> <capability> <allow|ask|deny|default>
                                       Override one matrix cell (push allow: the agent pushes,
                                       publishes, deploys and releases on its own; rm -r is the delete cell)
  policy set-paths <row> <glob,...|none|default>
                                       Paths outside the project the row may read/edit (extraPaths),
                                       e.g. "~/.claude/CLAUDE.md". default = none, for every row. Secrets,
                                       settings files and ~/.claude-manager stay excluded. Risk: docs/policy.md
  policy set-flag workers-ask-manager <on|off>
                                       A worker's Ask goes to its manager (on, the default), or
                                       prompts you directly (off)
  policy set-flag main-uses-agent-row <on|off>
                                       Your own session started as a role (claude --agent manager) uses that
                                       role's row (on, the default), or always the main row (off)
  policy set-flag handback-guard <on|off>
                                       A manager that ends its turn asking you for something its row allows
                                       is told once to do it (on, the default), or may ask (off)
  policy enable | disable [--dry-run]  Turn the stored policy on or off (disable reverts settings)
  policy audit [--since 7d] [--role <r>] [--decision <d>] [--limit 20]
                                       Recent hook decisions

Scope: user = ~/.claude/settings.json (default), project = <git root>/.claude/settings.local.json.`;

const WORKERS_FLAG = "workers-ask-manager";
const MAIN_AGENT_FLAG = "main-uses-agent-row";
const HANDBACK_FLAG = "handback-guard";
const FLAGS = { [WORKERS_FLAG]: setWorkersAskManager, [MAIN_AGENT_FLAG]: setMainUsesAgentRow, [HANDBACK_FLAG]: setHandbackGuard } as const;

const opts = (args: string[], options: Record<string, { type: "string" | "boolean"; default?: string | boolean }>, positionals = true) =>
  parseArgs({ args, options, allowPositionals: positionals });

export const policyCommand: Command = {
  name: "policy",
  summary: "Per-role permission policy (hook, settings rules, audit)",
  usage: USAGE,
  async run(args) {
    const [sub, ...rest] = args;
    const flags = { "dry-run": { type: "boolean", default: false }, yes: { type: "boolean", default: false } } as const;
    switch (sub) {
      case "show":
        return showPolicy(opts(rest, { json: { type: "boolean", default: false } }, false).values.json as boolean);
      case "apply": {
        const { values: v, positionals: [preset, extra] } = opts(rest, {
          ...flags, scope: { type: "string", default: "user" }, "accept-edits": { type: "boolean", default: false }, ...DEV_HOOK_OPTION,
        });
        if (!preset) throw usageError("policy apply", `missing preset: use ${PRESET_NAMES.join(", ")}`, USAGE);
        if (!isPresetName(preset)) throw usageError("policy apply", `unknown preset "${preset}": use ${PRESET_NAMES.join(", ")}`, USAGE);
        if (extra) throw usageError("policy apply", `unexpected argument "${extra}"`, USAGE);
        if (v.scope !== "user" && v.scope !== "project") throw new CliError(`policy apply: invalid --scope "${v.scope}". Use user or project`);
        const projectDir = v.scope === "project" ? gitRoot() : undefined;
        const defaultMode = v["accept-edits"] ? ("acceptEdits" as const) : undefined;
        return runPolicyChange((c) => applyPreset(c, preset, v.scope as "user" | "project", { projectDir, defaultMode }), {
          dryRun: v["dry-run"] as boolean, yes: v.yes as boolean, confirm: true, devHook: v["dev-hook"] as boolean, done: `Applied ${preset} policy (${v.scope} scope).`,
        });
      }
      case "set": {
        const [row, cap, decision, ...more] = opts(rest, {}).positionals;
        if (!row || !cap || !decision || more.length) throw usageError("policy set", "expected <row> <capability> <allow|ask|deny|default>", USAGE);
        return runPolicyChange((c, m) => setCell(c, row, cap, decision, skippedPresets(m)), { dryRun: false, yes: true, confirm: false, done: `Set ${row}.${cap} = ${decision}.` });
      }
      case "set-paths": {
        const [row, list, ...more] = opts(rest, {}).positionals;
        if (!row || !list || more.length) throw usageError("policy set-paths", "expected <row> <glob,...|none|default>", USAGE);
        const globs = list === "default" ? null : list === "none" ? [] : list.split(",").map((g) => g.trim()).filter(Boolean);
        return runPolicyChange((c, m) => setExtraPaths(c, row, globs, skippedPresets(m)), { dryRun: false, yes: true, confirm: false, done: `Set ${row}.extraPaths = ${list}.` });
      }
      case "set-flag": {
        const [name, value, ...more] = opts(rest, {}).positionals;
        const set = name && Object.hasOwn(FLAGS, name) ? FLAGS[name as keyof typeof FLAGS] : undefined;
        if (!set || (value !== "on" && value !== "off") || more.length) {
          throw usageError("policy set-flag", `expected ${WORKERS_FLAG} <on|off>, ${MAIN_AGENT_FLAG} <on|off> or ${HANDBACK_FLAG} <on|off>`, USAGE);
        }
        return runPolicyChange((c) => set(c, value === "on"), { dryRun: false, yes: true, confirm: false, done: `Set ${name} = ${value}.` });
      }
      case "enable":
      case "disable": {
        const { values: v } = opts(rest, { "dry-run": flags["dry-run"] }, false);
        const on = sub === "enable";
        return runPolicyChange(on ? enablePolicy : disablePolicy, {
          dryRun: v["dry-run"] as boolean, yes: true, confirm: false, done: on ? "Policy enabled." : "Policy disabled; settings reverted.",
        });
      }
      case "audit": {
        const { values: v } = opts(rest, {
          since: { type: "string", default: "7d" }, role: { type: "string" }, decision: { type: "string" }, limit: { type: "string", default: "20" },
        }, false);
        return auditPolicy({ since: v.since as string, role: v.role as string | undefined, decision: v.decision as string | undefined, limit: v.limit as string });
      }
      default:
        throw usageError("policy", sub ? `unknown subcommand "${sub}"` : "missing subcommand", USAGE);
    }
  },
};
