import { runAsk, runInbound } from "./nodes.ask.command.ts";
import { runLaptop } from "./nodes.laptop.ts";

/** Usage lines of the two node-side verbs that carry messages between managers. */
export const PEER_USAGE = `  nodes ask --title <t> --body <text> [--thread <id>] [--wait] [--timeout <duration>] [--json]
      Ask the laptop manager; its answer comes back as a message, or as the result with --wait (exit 3: no answer in time).
  nodes inbound --thread <id> --reply-id <id> --title <t> --text <text> [--manager <id>]   (the laptop's ssh only)`;

const LAPTOP_VERBS = new Set(["add", "list", "rm", "pull", "digest", "ack", "send", "reply"]);

/** Runs a laptop verb, `nodes ask` or `nodes inbound` (each parses its own options); undefined for any other verb. */
export function runRouted(verb: string, args: string[]): Promise<number> | undefined {
  if (LAPTOP_VERBS.has(verb)) return runLaptop(verb, args, {});
  if (verb === "ask") return runAsk(args);
  if (verb === "inbound") return runInbound(args);
  return undefined;
}
