import { HostCallError } from "../host/host.client.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// show_owner: "show me where X is". Offers a spot on the dashboard tab the owner has open (host verb `ui.show`); the tab asks
// him first and moves only on his click. With no tab open the manager gives the open_link address instead.

export interface ShowToolDeps {
  managerId: string;
  call: (req: HostCall) => Promise<unknown>;
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const NO_TAB = "No dashboard tab is open, so nothing was shown. Give the owner the address from open_link instead.";

export function showTool(d: ShowToolDeps): McpTool {
  return {
    name: "show_owner",
    description:
      "When the owner asks where something is or says 'show me', offer to show it on the dashboard he has open: he gets a prompt and the page opens, with the spot highlighted, only when he clicks Show me. " +
      "page is a dashboard route such as /settings/notifications; focus an element id on it; label says what it is. At most one every 5 s. With no tab open, use open_link.",
    inputSchema: {
      type: "object",
      properties: {
        page: { type: "string", description: "dashboard route, e.g. /settings/notifications" },
        focus: { type: "string", description: "element id on that page to highlight" },
        label: { type: "string", maxLength: 120, description: "what you show him, e.g. Notification sounds" },
      },
      required: ["page", "label"],
    },
    async handler(args) {
      const text = (k: string) => (typeof args[k] === "string" ? (args[k] as string).trim() : undefined);
      const [path, focus, label] = [text("page"), text("focus"), text("label")];
      if (!path || !label) return toolError("page and label are required, e.g. page /settings/notifications, label Notification sounds.");
      let res: HostResult<"ui.show">;
      try {
        res = (await d.call({ verb: "ui.show", args: { path, label, managerId: d.managerId, ...(focus ? { focus } : {}) } })) as HostResult<"ui.show">;
      } catch (err) {
        if (err instanceof HostCallError) return toolError(`Not shown: ${err.message}`);
        return toolError(`Not shown: claude-manager host is not reachable (${reasonOf(err)}). Give the owner the address from open_link.`);
      }
      return toolOk(res.delivered > 0 ? "Offered on the owner's dashboard; it opens when he clicks Show me. Tell him to look there." : NO_TAB);
    },
  };
}
