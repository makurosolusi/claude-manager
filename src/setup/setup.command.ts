import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import type { Command } from "../commands/command.types.ts";
import { jsonErrors } from "../control/control.cli.ts";
import { checkAppUpdate, runningApp, stageAppUpdate } from "../update/update.app.ts";
import { defaultReadyDeps } from "./setup.ready.deps.ts";
import { setupReady } from "./setup.ready.ts";
import { removeCli, setupApply, setupRepair, setupStatus } from "./setup.service.ts";

const SUBCOMMANDS = ["ready", "status", "apply", "repair", "remove-cli", "update-check", "update-stage"];

const print = (json: boolean, data: unknown, text: string) => console.log(json ? JSON.stringify(data) : text);

export const setupCommand: Command = {
  name: "setup",
  summary: "Make this computer ready (ready), or set up from the macOS app",
  usage: `Usage: claude-manager setup <ready|status|apply|repair|remove-cli|update-check|update-stage> [--json]

"ready" is what the install scripts end with; the rest is what the macOS app runs. All usable by hand.

  ready [options]        Install or repair everything: the Claude Code setup, Claude Code itself,
                         the background service and the dashboard. Safe to run again
      --no-service       Leave the service alone; the dashboard is started on its own
      --no-claude        Do not install Claude Code (also CLAUDE_MANAGER_NO_CLAUDE=1)
      --no-open          Do not open the browser
  status                What is set up: the claude-manager command in Terminal,
                         the Claude Code setup (manager, agents, hooks, status line),
                         and whether Claude Code itself is found
  apply [options]        Do the setup (both parts unless one is chosen)
      --cli              Only the command in Terminal (link in ~/.local/bin)
      --claude-setup     Only the Claude Code setup (same as "install")
      --replace          Use the app's command over another claude-manager already installed
  repair                 Fix a broken link or an old command after the app moved or updated, and a service
                         whose PATH lacks Claude Code's install folders
  remove-cli             Remove the link and the one line it added to your shell profile
  update-check           Whether a newer claude-manager app is released (version, notes, download size)
  update-stage           Download the newer app, verify its checksum and signature, and unpack it
                         under ~/.claude-manager/app-update for the app to swap in (refused in sleep mode)
      --app <path>       The running app to verify against (default: the app this program is in)`,
  async run(args) {
    const [sub, ...rest] = args;
    if (!sub || !SUBCOMMANDS.includes(sub)) throw new CliError(`usage: claude-manager setup <${SUBCOMMANDS.join("|")}> [--json]`);
    const { values } = parseArgs({ args: rest, options: { json: { type: "boolean", default: false }, cli: { type: "boolean", default: false }, "claude-setup": { type: "boolean", default: false }, replace: { type: "boolean", default: false }, app: { type: "string" }, "no-service": { type: "boolean", default: false }, "no-claude": { type: "boolean", default: false }, "no-open": { type: "boolean", default: false } } });
    const json = values.json!;
    if (sub === "ready") {
      return jsonErrors(json, console.log, async () => {
        const { result, lines } = await setupReady({ json, noService: values["no-service"], noClaude: values["no-claude"], noOpen: values["no-open"] }, defaultReadyDeps(json));
        print(json, result, lines.join("\n"));
        return result.ok ? 0 : 1;
      });
    }
    if (sub === "update-check" || sub === "update-stage") {
      return jsonErrors(json, console.log, async () => {
        if (sub === "update-check") {
          const c = await checkAppUpdate();
          print(json, { ok: true, ...c }, c.newer ? `claude-manager ${c.latest} is available (you have ${c.current})` : `up to date (${c.current})`);
          return 0;
        }
        const app = values.app ?? runningApp();
        if (!app) throw new CliError("update-stage updates the claude-manager app; run it from the app or pass --app <path to claude-manager.app>");
        const r = await stageAppUpdate(app);
        print(json, { ok: true, ...r }, `staged claude-manager ${r.version} at ${r.staged}`);
        return 0;
      });
    }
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
