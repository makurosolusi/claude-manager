import { CliError } from "../cli.error.ts";
import { serveStdio } from "../mcp/mcp.server.ts";
import type { HostCall } from "../host/host.types.ts";
import { buildTools } from "../mcp/mcp.tools.ts";
import { TERMINAL_MANAGER_ID } from "../mcp/mcp.switch.ts";
import { binaryRelay } from "../mcp/mcp.relay.ts";
import { isCompiledBinary } from "../update/compiled.binary.ts";

/**
 * `claude-manager mcp serve [--manager <id>]`: the MCP server on stdio (NDJSON JSON-RPC), started by a manager's claude
 * process. Offers request_policy_change, grants, brain notes and the whole app (app_read, app_change, usage, open_link); the manager id defaults to $CLAUDE_MANAGER_HOST_SESSION. Light imports only.
 */
export async function runMcp(args: string[]): Promise<number> {
  if (args[0] !== "serve") throw new CliError(`unknown mcp subcommand "${args[0] ?? ""}". Usage: claude-manager mcp serve [--manager <id>]`);
  const i = args.indexOf("--manager");
  const managerId = (i >= 0 ? args[i + 1] : undefined) ?? process.env.CLAUDE_MANAGER_HOST_SESSION ?? TERMINAL_MANAGER_ID;
  const call = async (req: HostCall): Promise<unknown> => (await import("../host/host.client.ts")).hostCall(req);
  const loadConfig = async () => (await import("../config/config.store.ts")).loadConfig();
  // A run from source has no installed binary to follow.
  const relay = isCompiledBinary() ? binaryRelay(process.execPath, ["mcp", ...args]) : undefined;
  await serveStdio(buildTools({ managerId, call, loadConfig }), Bun.stdin.stream(), (line) => void process.stdout.write(line), relay);
  return 0;
}
