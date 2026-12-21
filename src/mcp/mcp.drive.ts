import { DRIVE_OPS, DRIVE_SCROLL, type DriveArgs, type DriveResult } from "../host/drive.types.ts";
import { HostCallError } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// drive_dashboard (T-838): the manager opens, points at and clicks things on the dashboard tab the owner has open (host verb
// `ui.drive`). Owner-only things are refused by the tab; the owner clicks those himself.

export interface DriveToolDeps {
  managerId: string;
  call: (req: HostCall) => Promise<unknown>;
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** What the manager should do next for each refusal. */
const NEXT: Partial<Record<NonNullable<DriveResult["error"]>, string>> = {
  "no-tab": "No dashboard tab is open. Give the owner the address from open_link instead.",
  hidden: "The owner's dashboard tab is not visible. Tell him where to look, or use show_owner.",
  off: "The owner turned driving off (Settings > General). Use show_owner instead.",
  refused: "This one is the owner's to click: it is pointed out on his screen; tell him what to click and why.",
  "not-found": "That ref is not on the page. Run look and use a ref from the new snapshot.",
};

export function driveTool(d: DriveToolDeps): McpTool {
  return {
    name: "drive_dashboard",
    description:
      "Drive the dashboard tab the owner has open when he asks you to open, show or click something there (buka, tunjukkan, klik): the page moves with a visible cursor and he can Undo or Stop. " +
      "Start with op look, then use refs from the snapshot it returns (a spot id or role:Label); never guess CSS. Ops: look; go {path: a dashboard route like /settings/voice}; point, open, click {target}; " +
      "set {target, value: true/false or a choice}; scroll {dir}; back; undo. Every op returns a fresh snapshot. " +
      "Click and set on owner-only things (protection, budget, secrets, approvals, delete and similar) are refused; the owner clicks those himself. One op at a time.",
    inputSchema: {
      type: "object",
      properties: {
        op: { enum: [...DRIVE_OPS] },
        path: { type: "string", description: "for go: a dashboard route, e.g. /settings/voice" },
        target: { type: "string", maxLength: 120, description: "a ref from the last snapshot" },
        value: { type: ["string", "boolean"], description: "for set: true/false for a switch, or the option to select" },
        dir: { enum: [...DRIVE_SCROLL] },
        label: { type: "string", maxLength: 120, description: "what you are doing, shown to the owner, e.g. opened Settings > Voice" },
      },
      required: ["op"],
    },
    async handler(args) {
      // Passed as given: the host checks every field and answers bad-args.
      const req = Object.fromEntries(["op", "path", "target", "value", "dir", "label"].filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
      let res: DriveResult;
      try {
        res = (await d.call({ verb: "ui.drive", args: { ...req, managerId: d.managerId } as unknown as DriveArgs })) as DriveResult;
      } catch (err) {
        if (err instanceof HostCallError) return toolError(`Not done: ${err.message}`);
        return toolError(`Not done: claude-manager host is not reachable (${reasonOf(err)}). Give the owner the address from open_link.`);
      }
      const next = !res.ok && res.error ? NEXT[res.error] : undefined;
      const body = JSON.stringify(next ? { ...res, next } : res);
      return res.ok ? toolOk(body) : toolError(body);
    },
  };
}
