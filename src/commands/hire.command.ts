import { parseArgs } from "node:util";
import { previewHire, type HirePreview } from "../agents/agents.hire.ts";
import { pluginAgents } from "../agents/agents.origin.ts";
import { hireBuild, parseRef, requireUpstream } from "../agents/agents.upstream.ts";
import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { callerOf, terminalAsk, withOwnerYes } from "../control/control.caller.ts";
import { fireRole } from "../roles/roles.service.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { hireAgentFile, readAgentFileArg } from "./hire.file.ts";

const HIRE_USAGE = `Usage: claude-manager hire <ref> [--as <name>] [--divisions <id,...>] [--yes] [--accept-code] [--keep|--take] [--accept-new-tools] [--allow-downgrade]

  <ref> is plugin:agent, the path of an agent .md file in an "agents" folder, or the path of a .agent file from "claude-manager export".
  A .agent file is recognised by its content. It installs as a new agent, or updates the one you installed from it. It
  shows who signed it ("Unverified" when no market did) and lists any skill files: code that runs on your machine,
  which only you can accept (--accept-code). --keep|--take choose for an edited copy; --accept-new-tools allows an
  update that adds tools; --allow-downgrade installs a file older than your copy.
  Copies the agent into your pool as a custom role you can edit. It joins only the divisions you name.
  The original is not touched. hooks, mcpServers, permissionMode and unknown frontmatter keys are
  not copied; the preview lists them. Without --yes it shows the preview and asks (a terminal is required).

  --as <name>             Local name (default: plugin:agent -> plugin-agent; -2, -3 when taken)
  --divisions <id,...>    Put it on these divisions' teams ("default" is the plain manager's); none = no team
  --yes                   Hire without asking

Examples:
  claude-manager hire my-plugin:code-reviewer --yes
  claude-manager hire ./coder.agent --as coder-copy --yes`;

const FIRE_USAGE = `Usage: claude-manager fire <name> [--yes]

  Removes a hired or custom agent: its config entry, its model pin and its agent file. Presets
  can't be fired (disable them with "roles rm"). Without --yes it asks (a terminal is required).`;

const FILE_OPTIONS = {
  "accept-code": { type: "boolean", default: false }, keep: { type: "boolean", default: false }, take: { type: "boolean", default: false },
  "accept-new-tools": { type: "boolean", default: false }, "allow-downgrade": { type: "boolean", default: false },
} as const;

const ask = (question: string, yes: boolean, what: string): boolean => {
  if (yes) return true;
  const asker = terminalAsk();
  if (!asker) throw new CliError(`${what}; pass --yes when not on a terminal`);
  return asker(question);
};

function show(p: HirePreview): void {
  const tools = p.tools ? p.tools.map((t) => (t.risk === "high" ? `${t.name} [risky]` : t.name)).join(", ") : "all tools except Agent [risky]";
  console.log(`Hire ${p.ref} as "${p.name}"\n  tier: ${p.tier}\n  tools: ${tools}\n  prompt: ${p.promptWords} words`);
  if (p.dropped.length) console.log(`  not copied: ${p.dropped.join(", ")}`);
  if (p.droppedTools.length) console.log(`  unknown tools left out: ${p.droppedTools.join(", ")}`);
}

export const hireCommand: Command = {
  name: "hire",
  summary: "Copy a plugin or file agent into your team",
  usage: HIRE_USAGE,
  async run(args) {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { as: { type: "string" }, divisions: { type: "string" }, yes: { type: "boolean", default: false }, ...FILE_OPTIONS } });
    if (positionals.length !== 1) throw usageError("hire", "give exactly one <plugin:agent | path>", HIRE_USAGE);
    const text = await readAgentFileArg(positionals[0]!);
    if (text !== undefined) return hireAgentFile(positionals[0]!, text, { ...values, acceptCode: values["accept-code"], acceptNewTools: values["accept-new-tools"], allowDowngrade: values["allow-downgrade"] });
    const ref = parseRef(positionals[0]);
    const preview = previewHire(await loadConfig(), ref, await requireUpstream(ref, await pluginAgents([])), values.as);
    show(preview);
    if (!ask("Hire it? [y/N]", values.yes, "hire needs a confirmation")) {
      console.log("Cancelled, nothing changed.");
      return 1;
    }
    const { build, done } = hireBuild(ref, values.as, () => pluginAgents([]), values.divisions?.split(",").filter(Boolean));
    const caller = callerOf();
    const { applied } = await withOwnerYes(caller, undefined, () => applyConfig(build, { caller }));
    console.log(`hired ${done.name}; re-applied ${applied} install(s)`);
    if (done.mapped?.dropped.length) console.log(`not copied: ${done.mapped.dropped.join(", ")}`);
    return 0;
  },
};

export const fireCommand: Command = {
  name: "fire",
  summary: "Remove a hired or custom agent",
  usage: FIRE_USAGE,
  async run(args) {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { yes: { type: "boolean", default: false } } });
    if (positionals.length !== 1) throw usageError("fire", "give exactly one <name>", FIRE_USAGE);
    const name = positionals[0]!;
    if (!ask(`Fire "${name}"? Its agent file is removed. [y/N]`, values.yes, "fire needs a confirmation")) {
      console.log("Cancelled, nothing changed.");
      return 1;
    }
    const caller = callerOf();
    const { applied } = await withOwnerYes(caller, undefined, () => applyConfig((c, m) => fireRole(c, name, m), { caller }));
    console.log(`fired ${name}; re-applied ${applied} install(s)`);
    return 0;
  },
};
