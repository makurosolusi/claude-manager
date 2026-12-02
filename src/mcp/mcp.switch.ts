import { HostCallError } from "../host/host.client.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// manager_switch_division: the owner asks the manager to become another division's manager ("switch to backend").

/** Manager id of an MCP server the host did not start: a session in the owner's own terminal. */
export const TERMINAL_MANAGER_ID = "unknown";

export interface SwitchToolDeps {
  managerId: string;
  call: (req: HostCall) => Promise<unknown>;
  /** The project the session runs in; defaults to the server's cwd. */
  project?: string;
  /** Test seam: the terminal switch (sets the project's division, returns the /restart line). */
  switchTerminal?: (division: string, project: string) => Promise<string>;
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A terminal session: makes the division the project default and returns the line the owner must act on. */
async function terminalSwitch(d: SwitchToolDeps, division: string) {
  try {
    const run = d.switchTerminal ?? (await import("../divisions/divisions.terminal.ts")).switchTerminalSession;
    const hint = await run(division, d.project ?? process.cwd());
    return toolOk(`Not switched yet: this session runs in the owner's terminal. Tell the owner word for word: ${hint}`);
  } catch (err) {
    return toolError(`Not switched: ${reasonOf(err)}. Tell the owner; never replace their own agent setting without their yes.`);
  }
}

/** Switches this manager: through the host (restart after this reply), or for a terminal session via the project setting. */
export function switchTool(d: SwitchToolDeps): McpTool {
  return {
    name: "manager_switch_division",
    description:
      "Switch yourself to another division's manager when the owner asks (e.g. 'switch to backend'). In the claude-manager host it restarts you on this same conversation as that division's manager after this reply; " +
      "in the owner's terminal it sets the project's division and returns an instruction to relay word for word. Accepts the division id or name; 'default' is the plain manager. Never claim a switch this tool did not confirm.",
    inputSchema: { type: "object", properties: { division: { type: "string", description: "division id or name, e.g. backend" } }, required: ["division"] },
    async handler(args) {
      const division = typeof args.division === "string" ? args.division.trim() : "";
      if (!division) return toolError("division is required, e.g. backend.");
      if (d.managerId === TERMINAL_MANAGER_ID) return terminalSwitch(d, division);
      let res: HostResult<"switch">;
      try {
        res = (await d.call({ verb: "switch", args: { managerId: d.managerId, division, by: "manager" } })) as HostResult<"switch">;
      } catch (err) {
        if (err instanceof HostCallError) return toolError(`Not switched: ${err.message}`);
        return toolError(`Not switched: claude-manager host is not reachable (${reasonOf(err)}). Tell the owner.`);
      }
      if (res.outcome === "unchanged") return toolOk(`Already the ${res.label} manager; nothing to switch.`);
      if (res.outcome === "scheduled") return toolOk(`Switching to ${res.label} after this reply.`);
      return toolOk(`${res.note}.`);
    },
  };
}
