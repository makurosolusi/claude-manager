import { parseArgs } from "node:util";
import type { Ask } from "../control/control.caller.ts";
import { skippedPresets } from "../install/install.manifest.ts";
import { setCell } from "../policy/policy.service.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { auditPolicy } from "./policy.command.audit.ts";
import { runPolicyChange } from "./policy.command.apply.ts";
import { showPolicy } from "./policy.command.show.ts";

const USAGE = `Usage: claude-manager policy [<subcommand>]     (policy alone = policy show)

  policy show [--json]                 The protection mode, and the cells you set (nothing else differs from the rule)
  policy set <agent> <capability> <allow|ask|deny|default>
                                       Set one cell, honoured in every protection mode. Agents: main, your roles,
                                       unknown (every other agent). default = clear the cell. A new
                                       allow asks you in the terminal; an agent can't set one
  policy audit [--since 7d] [--role <r>] [--decision <d>] [--limit 20]
                                       What was asked, denied or noticed (push, recursive delete, secret files)

Protection itself: claude-manager protect [ask|manager|off]`;

export const PRESETS_GONE = 'the old strict/balanced/autonomous presets are gone: protection is one switch now, "claude-manager protect ask|manager|off"';

/** `env` and `ask` are test seams. */
export async function runPolicy(args: string[], deps: { env?: NodeJS.ProcessEnv; ask?: Ask } = {}): Promise<number> {
  const [sub, ...rest] = !args.length || args[0] === "--json" ? ["show", ...args] : args;
  switch (sub) {
    case "show":
      return showPolicy(parseArgs({ args: rest, options: { json: { type: "boolean", default: false } } }).values.json);
    case "apply":
      return console.log(PRESETS_GONE), 0;
    case "set": {
      const [row, cap, decision, ...more] = parseArgs({ args: rest, allowPositionals: true }).positionals;
      if (!row || !cap || !decision || more.length) throw usageError("policy set", "expected <agent> <capability> <allow|ask|deny|default>", USAGE);
      return runPolicyChange((c, m) => setCell(c, row, cap, decision, skippedPresets(m)), `Set ${row}.${cap} = ${decision}.`, deps);
    }
    case "audit": {
      const { values: v } = parseArgs({
        args: rest,
        options: { since: { type: "string", default: "7d" }, role: { type: "string" }, decision: { type: "string" }, limit: { type: "string", default: "20" } },
      });
      return auditPolicy(v);
    }
    default:
      throw usageError("policy", `unknown subcommand "${sub}"`, USAGE);
  }
}

export const policyCommand: Command = {
  name: "policy",
  summary: "Cells you set for one agent, and the audit of what agents did",
  usage: USAGE,
  run: (args) => runPolicy(args),
};
