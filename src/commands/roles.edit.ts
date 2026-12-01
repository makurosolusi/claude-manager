import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { callerOf, withOwnerYes } from "../control/control.caller.ts";
import type { Tier } from "../config/config.store.ts";
import { updateRole } from "../roles/roles.service.ts";
import type { AgentPatch, ResetField } from "../server/agents.types.ts";
import { usageError } from "./command.usage.ts";

export const EDIT_USAGE = `Usage: claude-manager roles edit <name> [flags]
  --description <text>   "When to use" text
  --tier <think|work|basic> | --pin <model> | --default   (choose one) model routing
  --tools <A,B,...|all>  Tool allowlist; "all" = no allowlist
  --disallowed-tools <A,B,...|none>   Blocked tools; "none" = block nothing
  --color <name>         red, blue, green, yellow, purple, orange, pink or cyan
  --effort <level>       low, medium, high, xhigh or max (Claude Code effort for this agent)
  --prompt-file <path>   System prompt from a file (empty file = default prompt)
  --reset [all|field,...]   Back to the default first: all, or description, tools,
                         disallowed-tools, color, effort, prompt, model
  --enable | --disable   Presets only`;

async function readPrompt(path: string): Promise<string> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new CliError(`--prompt-file: cannot read "${path}" (file not found)`);
  return file.text();
}

const list = (text: string) => text.split(",").map((t) => t.trim()).filter(Boolean);

/** A bare `--reset` (last, or followed by another flag) means `--reset all`. */
function withResetValue(rest: string[]): string[] {
  return rest.flatMap((arg, i) => (arg === "--reset" && (rest[i + 1] === undefined || rest[i + 1]!.startsWith("--")) ? [arg, "all"] : [arg]));
}

/** "all" = every field; otherwise a comma list, dashes accepted for underscores (the service validates the names). */
const toReset = (value: string): AgentPatch["reset"] => (value.trim() === "all" ? true : (list(value).map((f) => f.replaceAll("-", "_")) as ResetField[]));

/** Builds the same AgentPatch that PATCH /api/agents/:name receives. */
async function buildPatch(rest: string[]): Promise<AgentPatch> {
  const { values: v } = parseArgs({
    args: withResetValue(rest),
    options: {
      description: { type: "string" },
      tier: { type: "string" },
      pin: { type: "string" },
      default: { type: "boolean" },
      tools: { type: "string" },
      "disallowed-tools": { type: "string" },
      color: { type: "string" },
      effort: { type: "string" },
      "prompt-file": { type: "string" },
      reset: { type: "string" },
      enable: { type: "boolean" },
      disable: { type: "boolean" },
    },
  });
  if ([v.tier, v.pin, v.default].filter((x) => x !== undefined).length > 1) throw new CliError("--tier, --pin and --default are mutually exclusive");
  if (v.enable && v.disable) throw new CliError("--enable and --disable are mutually exclusive");
  const patch: AgentPatch = {};
  if (v.reset !== undefined) patch.reset = toReset(v.reset);
  if (v.description !== undefined) patch.description = v.description;
  if (v.tier !== undefined) patch.model = { tier: v.tier as Tier }; // the service validates the tier
  if (v.pin !== undefined) patch.model = { pin: v.pin };
  if (v.default) patch.model = { default: true };
  if (v.tools !== undefined) patch.tools = v.tools.trim() === "all" ? null : list(v.tools);
  const blocked = v["disallowed-tools"];
  if (blocked !== undefined) patch.disallowed_tools = blocked.trim() === "none" ? null : list(blocked);
  if (v.color !== undefined) patch.color = v.color;
  if (v.effort !== undefined) patch.effort = v.effort;
  if (v["prompt-file"] !== undefined) patch.prompt = await readPrompt(v["prompt-file"]);
  if (v.enable) patch.enabled = true;
  if (v.disable) patch.enabled = false;
  return patch;
}

/** `roles edit <name> [flags]`: same service path as the PATCH handler; writes only when the config changed. */
export async function editRole(name: string, rest: string[]): Promise<number> {
  const patch = await buildPatch(rest);
  if (Object.keys(patch).length === 0) throw usageError("roles edit", "nothing to change; pass at least one flag", EDIT_USAGE);
  const caller = callerOf();
  const { applied } = await withOwnerYes(caller, undefined, () => applyConfig((c, m) => updateRole(c, name, patch, m), { skipUnchanged: true, caller }));
  console.log(`updated ${name}; re-applied ${applied} install(s)`);
  return 0;
}
