import { parseArgs } from "node:util";
import { exportAgentFile } from "../agentfile/agentfile.export.ts";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager export <name> [--out <path>] [--force]

  Writes an agent as one shareable <name>.agent file in the current folder (or --out). Whoever gets it installs it with
  "claude-manager hire" and the file path. A market agent exports as the market signed it; any other agent exports unsigned, with its
  own skill folder. Refuses an agent that holds a secret or a personal path (the file and line are named).

  --out <path>   Where to write the file (default ./<name>.agent)
  --force        Replace the file when it exists

Example:
  claude-manager export coder --out ./coder.agent`;

export const exportCommand: Command = {
  name: "export",
  summary: "Save an agent as one shareable .agent file",
  usage: USAGE,
  async run(args) {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { out: { type: "string" }, force: { type: "boolean", default: false } } });
    if (positionals.length !== 1) throw usageError("export", "give exactly one <name>", USAGE);
    const { filename, text, note } = await exportAgentFile(await loadConfig(), positionals[0]!);
    const path = values.out ?? `./${filename}`;
    if (!values.force && (await Bun.file(path).exists())) throw new CliError(`${path} already exists; pass --force to replace it`, 1, "conflict");
    await Bun.write(path, text);
    console.log(`wrote ${path}`);
    if (note) console.log(note);
    return 0;
  },
};
