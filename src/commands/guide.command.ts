import { parseArgs } from "node:util";
import { guide } from "../guide/guide.service.ts";
import type { Command } from "./command.types.ts";

export const guideCommand: Command = {
  name: "guide",
  summary: "Who you are here, what you can do, and the correct command for it",
  usage: `Usage: claude-manager guide [<topic|command>] [--json]

Read-only and offline; works without the host. Without a topic: your role, project, workers, agents, the current
state and what you can do. With a topic or a command: what to do and examples that work as they are.
Topic nodes (also: machines): the machines you can reach and how.
Topic browser: a real browser for agents, logins, secrets and the owner's take-over.
Topic plain-words: how to word a message to the owner.`,
  async run(args) {
    const { values, positionals } = parseArgs({ args, options: { json: { type: "boolean", default: false } }, allowPositionals: true });
    const g = await guide(positionals);
    console.log(values.json ? JSON.stringify(g.data, null, 2) : g.text);
    return 0;
  },
};
