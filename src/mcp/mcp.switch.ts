import { HostCallError } from "../host/host.client.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// manager_switch_division: the owner asks the manager to become another division's manager ("switch to backend").

export interface SwitchToolDeps {
  managerId: string;
  call: (req: HostCall) => Promise<unknown>;
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Asks the host to restart this manager as the division's manager on the same conversation, after this reply. */
export function switchTool(d: SwitchToolDeps): McpTool {
  return {
    name: "manager_switch_division",
    description:
      "Switch yourself to another division's manager when the owner asks (e.g. 'switch to backend'). The host restarts you on this same conversation as that division's manager after this reply; " +
      "your workers then come from its roster. Accepts the division id or name; 'default' is the plain manager. Never claim a switch this tool did not confirm.",
    inputSchema: { type: "object", properties: { division: { type: "string", description: "division id or name, e.g. backend" } }, required: ["division"] },
    async handler(args) {
      const division = typeof args.division === "string" ? args.division.trim() : "";
      if (!division) return toolError("division is required, e.g. backend.");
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
