import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { applyConfig, type ConfigBuild } from "../config/config.apply.ts";
import { type Config, isTier, loadConfig, TIERS } from "../config/config.store.ts";
import { callerOf, withOwnerYes } from "../control/control.caller.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import { roleModel } from "../roles/roles.render.ts";
import { addRole, API_FIELD, disableRole, enableRole, setRoleModel } from "../roles/roles.service.ts";
import { customizedFields } from "../config/config.roles.ts";
import type { ModelChoice } from "../server/agents.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { editRole } from "./roles.edit.ts";

function list(config: Config): void {
  const roles = resolveRoles(config);
  const width = Math.max(...roles.map((r) => r.name.length));
  for (const r of roles) {
    const model = r.model ? `${r.model} (pinned)` : `${roleModel(r)} -> ${config.tiers[r.tier]}`;
    const tools = r.tools ? r.tools.join(",") : `all except ${r.disallowedTools?.join(",") ?? "-"}`;
    const edited = customizedFields(config.roleOverrides, r.name).map((f) => API_FIELD[f]);
    const mark = edited.length ? `  [customized: ${edited.join(", ")}]` : "";
    console.log(`${r.name.padEnd(width)}  ${r.tier.padEnd(5)}  ${model.padEnd(32)}  ${r.source.padEnd(6)}  ${tools}${mark}`);
  }
  if (config.disabledRoles.length) console.log(`\ndisabled: ${config.disabledRoles.join(", ")}`);
}

async function save(build: ConfigBuild, message: string): Promise<number> {
  const caller = callerOf();
  const { applied } = await withOwnerYes(caller, undefined, () => applyConfig(build, { caller }));
  console.log(`${message}; re-applied ${applied} install(s)`);
  return 0;
}

function toChoice(value: string): ModelChoice {
  if (value === "default") return { default: true };
  return isTier(value) ? { tier: value } : { pin: value };
}

const USAGE = `Usage: claude-manager roles [subcommand]

  roles                                   List roles with tier, model and tools
  roles set <role> <tier|model>           Move a role to a tier (think|work|basic) or pin
                                          a model alias/ID (e.g. fable, claude-sonnet-5-5)
  roles set <role> default                Remove the override
  roles add <name> --tier <t> --description <text> [--tools A,B] [--prompt <text>]
                                          Create a custom role (no --tools = all except Agent)
  roles edit <name> [--description <t>] [--tier <t>|--pin <m>|--default] [--tools A,B|all]
                                          [--disallowed-tools A,B|none] [--color <c>]
                                          [--prompt-file <path>] [--reset [all|field,...]]
                                          [--enable|--disable]
                                          Edit or reset any role's fields (presets included)
  roles rm <name>                         Delete a custom role, or disable a preset
  roles enable <name>                     Re-enable a disabled preset

Changes are applied to every scope where claude-manager is installed.

Example:
  claude-manager roles add ui-ux --tier work --tools Read,Grep,Glob,Edit,Write \\
    --description "Designs UI layouts, accessibility and visual polish"`;

export const rolesCommand: Command = {
  name: "roles",
  summary: "List, tune, add or remove roles",
  usage: USAGE,
  async run(args) {
    const config = await loadConfig();
    const [sub, name, ...rest] = args;
    if (!sub) {
      list(config);
      return 0;
    }
    if (!name) throw usageError(`roles ${sub}`, "missing role name", USAGE);
    switch (sub) {
      case "set": {
        const value = rest[0];
        if (!value) throw usageError("roles set", "missing <tier|model>", USAGE);
        return save((c) => setRoleModel(c, name, toChoice(value)), `${name} -> ${value}`);
      }
      case "add": {
        const { values } = parseArgs({
          args: rest,
          options: {
            tier: { type: "string" },
            description: { type: "string" },
            tools: { type: "string" },
            prompt: { type: "string" },
          },
        });
        if (!values.tier || !isTier(values.tier)) throw new CliError(`--tier is required: ${TIERS.join(", ")}`);
        if (!values.description) throw new CliError("--description is required (Claude uses it to pick the role)");
        const tools = values.tools?.split(",").map((t) => t.trim()).filter(Boolean);
        const input = { name, description: values.description, model: { tier: values.tier }, tools: tools ?? null, prompt: values.prompt };
        return save((c) => addRole(c, input), `added ${name}`);
      }
      case "edit":
        return editRole(name, rest);
      case "rm":
        return save((c, m) => disableRole(c, name, m), `removed ${name}`);
      case "enable":
        return save((c) => enableRole(c, name), `enabled ${name}`);
      default:
        throw usageError("roles", `unknown subcommand "${sub}"`, USAGE);
    }
  },
};
