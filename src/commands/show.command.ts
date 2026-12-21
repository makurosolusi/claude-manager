import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager show <path> --label <text> [--focus <id>]

Offer to show the owner a spot on the dashboard tab he has open. He sees "<manager> wants to show you: <label>" and the
page opens, with the spot highlighted, only when he clicks Show me. At most one offer every 5 s per manager.
  <path>          a dashboard route, e.g. /settings/notifications
  --label <text>  what it is, in a few words
  --focus <id>    an element id on that page to highlight

With no dashboard tab open nothing is shown (exit 1): give the owner the address from \`claude-manager open <page> --print\`.

Examples:
  claude-manager show /settings/notifications --label "Notification sounds"
  claude-manager show /settings --focus voice --label "Manager voice"`;

/** Seams for tests: the host and the output. */
export interface ShowDeps {
  call?: (req: HostCall) => Promise<unknown>;
  env?: Record<string, string | undefined>;
  out?: (text: string) => void;
}

export async function runShow(args: string[], d: ShowDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { label: { type: "string" }, focus: { type: "string" } }, allowPositionals: true });
  const [path, ...extra] = positionals;
  if (!path || extra.length || !values.label) throw new CliError(`a path and --label are required\n${USAGE}`, 2);
  const managerId = (d.env ?? process.env)[HOST_SESSION_ENV];
  const req = { path, label: values.label, ...(values.focus ? { focus: values.focus } : {}), ...(managerId ? { managerId } : {}) };
  const res = (await (d.call ?? hostCall)({ verb: "ui.show", args: req })) as HostResult<"ui.show">;
  const out = d.out ?? ((t: string) => void process.stdout.write(t));
  if (!res.delivered) {
    out("No dashboard tab is open; nothing was shown. Give the owner the address from `claude-manager open <page> --print`.\n");
    return 1;
  }
  out("Offered on the owner's dashboard; it opens when he clicks Show me.\n");
  return 0;
}

export const showCommand: Command = {
  name: "show",
  summary: "Offer to show the owner a spot on his open dashboard",
  usage: USAGE,
  run: (args) => runShow(args),
};
