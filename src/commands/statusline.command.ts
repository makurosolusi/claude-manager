import { CliError } from "../cli.error.ts";
import { runOpCli } from "../control/control.cli.ts";
import { findOp } from "../control/ops.catalog.ts";
import { loadConfig } from "../config/config.store.ts";
import { previewStatusLine } from "../statusline/statusline.render.ts";
import { statusLineView } from "../statusline/statusline.status.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager statusline use <standard|minimal|off> [--dry-run] [--json]
       claude-manager statusline status [--json]
       claude-manager statusline preview [--json]

The line under the prompt in Claude Code: model, context, limits, sleep, workers, what needs you.
Without a subcommand it prints that line from Claude Code's JSON on stdin (Claude Code runs this).

  use standard|minimal   Show it. A status line of your own is kept aside and comes back with "off"
  use off                Hide it, for good: setup and update never turn it on again
  status                 What is on, and why it may not show in this folder
  preview                Both styles, with made-up numbers

Only the user settings are written, with a backup; uninstall restores them.
Exit codes: 0 done, 1 failed or refused, 2 wrong usage. The line itself always exits 0.`;

const EXIT_USAGE = 2;
const MODES = ["standard", "minimal", "off"];
const MODE_TEXT = { standard: "Standard", minimal: "Minimal", off: "Off" } as const;

async function status(json: boolean): Promise<void> {
  const v = await statusLineView(process.cwd());
  if (json) return console.log(JSON.stringify({ ok: true, mode: v.mode, state: v.state, installed: v.installed, notes: v.notes }));
  console.log(`Status line: ${MODE_TEXT[v.mode]}`);
  if (v.state === "yours") console.log("Your own status line is kept. Use ours instead: claude-manager statusline use standard");
  for (const n of v.notes) console.log(n);
}

async function preview(json: boolean): Promise<void> {
  const privacy = (await loadConfig()).dashboardPrivacy === true;
  const [standard, minimal] = [previewStatusLine("standard", privacy), previewStatusLine("minimal", privacy)];
  console.log(json ? JSON.stringify({ ok: true, standard, minimal }) : ["Standard", ...standard, "", "Minimal", ...minimal].join("\n"));
}

/** Runs `claude-manager statusline <subcommand>`; the bare command is the fast path in cli.ts. */
export async function runStatusLineCommand(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "use") {
    const [mode, ...flags] = rest;
    if (!mode || !MODES.includes(mode)) throw new CliError(`statusline use: expected ${MODES.join(", ")}`, EXIT_USAGE);
    return runOpCli(findOp("statusline.use")!, ["--mode", mode, ...flags]);
  }
  if (sub !== "status" && sub !== "preview") throw new CliError(`unknown statusline subcommand "${sub ?? ""}"`, EXIT_USAGE);
  if (rest.some((a) => a !== "--json")) throw new CliError(`statusline ${sub}: unexpected "${rest.find((a) => a !== "--json")}"`, EXIT_USAGE);
  await (sub === "status" ? status : preview)(rest.includes("--json"));
  return 0;
}

export const statuslineCommand: Command = { name: "statusline", summary: "The status line in Claude Code: standard, minimal or off", usage: USAGE, run: runStatusLineCommand };
