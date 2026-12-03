import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import type { Command } from "../commands/command.types.ts";
import { removeCli, setupApply, setupRepair, setupStatus } from "./setup.service.ts";

const SUBCOMMANDS = ["status", "apply", "repair", "remove-cli"];

const print = (json: boolean, data: unknown, text: string) => console.log(json ? JSON.stringify(data) : text);

export const setupCommand: Command = {
  name: "setup",
  summary: "Set up claude-manager from the macOS app (command, Claude Code, check)",
  usage: `Usage: claude-manager setup <status|apply|repair|remove-cli> [--json]

What the macOS app runs for its first-run setup; also usable by hand.

  status                 What is set up: the claude-manager command in Terminal,
                         the Claude Code setup (manager, agents, hooks, status line),
                         and whether Claude Code itself is found
  apply [options]        Do the setup (both parts unless one is chosen)
      --cli              Only the command in Terminal (link in ~/.local/bin)
      --claude-setup     Only the Claude Code setup (same as "install")
      --replace          Use the app's command over another claude-manager already installed
  repair                 Fix a broken link or an old command after the app moved or updated
  remove-cli             Remove the link and the one line it added to your shell profile`,
  async run(args) {
    const [sub, ...rest] = args;
    if (!sub || !SUBCOMMANDS.includes(sub)) throw new CliError(`usage: claude-manager setup <${SUBCOMMANDS.join("|")}> [--json]`);
    const { values } = parseArgs({ args: rest, options: { json: { type: "boolean", default: false }, cli: { type: "boolean", default: false }, "claude-setup": { type: "boolean", default: false }, replace: { type: "boolean", default: false } } });
    const json = values.json!;
    if (sub === "status") {
      const s = await setupStatus();
      print(json, { ok: true, ...s }, [`command in Terminal: ${s.cli.state}`, `Claude Code setup: ${s.claudeSetup.state}`, `Claude Code: ${s.claude.found ? s.claude.path : `not found; install with: ${s.claude.installCommand}`}`].join("\n"));
      return 0;
    }
    if (sub === "apply") {
      const both = !values.cli && !values["claude-setup"];
      const r = await setupApply({ cli: both || values.cli!, claudeSetup: both || values["claude-setup"]!, replace: values.replace });
      print(json, r, [...r.notes, ...Object.values(r.errors).map((e) => `failed: ${e}`)].join("\n") || "done");
      return r.ok ? 0 : 1;
    }
    if (sub === "repair") {
      const r = await setupRepair();
      print(json, { ok: true, ...r }, [...r.repaired, ...r.notes].join("\n") || "nothing to repair");
      return 0;
    }
    const r = await removeCli();
    print(json, { ok: true, ...r }, r.removedLink || r.removedRcLine ? "removed" : "nothing to remove");
    return 0;
  },
};
