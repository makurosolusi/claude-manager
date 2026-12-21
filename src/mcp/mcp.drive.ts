import { DRIVE_KEYS, DRIVE_OPS, DRIVE_PLAN_MAX, DRIVE_SCROLL, DRIVE_TYPE_MAX, type DriveArgs, type DriveResult } from "../host/drive.types.ts";
import { HostCallError } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// drive_dashboard (T-838): the manager opens, points at and clicks things on the dashboard tab the owner has open (host verb
// `ui.drive`). Owner-only things are refused by the tab; the owner clicks those himself.

export interface DriveToolDeps {
  managerId: string;
  call: (req: HostCall) => Promise<unknown>;
}

const FIELDS = ["op", "path", "target", "value", "submit", "key", "dir", "label", "text", "cell", "steps"];
const reasonOf =(err: unknown) => (err instanceof Error ? err.message : String(err));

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
      "point may add text (highlight those words inside the target) or cell {row: row label, col: column header} (a table cell); " +
      "set {target, value: true/false or a choice}; type {target: a textbox ref, value: the text, submit: true to press Enter after it, e.g. an address or search field}; " +
      `key {key: ${DRIVE_KEYS.join(", ")}; target optional, else the focused element}; scroll {dir}; back; undo. ` +
      "After a submit or key, check effect in the result: navigated (the route or the page's URL moved), changed (the field changed) or none (nothing visible happened: run look before you tell the owner it worked). " +
      `plan {steps: up to ${DRIVE_PLAN_MAX} of these ops, no nested plan}: the owner sees the steps once and presses Run (plans of only look, go, point, scroll and open run at once); ` +
      "they run in order and stop at the first error; you get each step's result and one snapshot. Every op returns a fresh snapshot. " +
      "Click, set, type and key on owner-only things (protection, budget, secrets, approvals, delete, password or key fields and similar) are refused; the owner does those himself. " +
      "Never put the typed text in label. One op at a time.",
    inputSchema: {
      type: "object",
      properties: {
        op: { enum: [...DRIVE_OPS] },
        path: { type: "string", description: "for go: a dashboard route, e.g. /settings/voice" },
        target: { type: "string", maxLength: 120, description: "a ref from the last snapshot" },
        value: { type: ["string", "boolean"], description: `for set: true/false for a switch, or the option to select; for type: the text (at most ${DRIVE_TYPE_MAX} characters)` },
        submit: { type: "boolean", description: "for type: press Enter after the text (a trailing new line in value means the same)" },
        key: { enum: [...DRIVE_KEYS], description: "for key: the key to press" },
        dir: { enum: [...DRIVE_SCROLL] },
        label: { type: "string", maxLength: 120, description: "what you are doing, shown to the owner, e.g. opened Settings > Voice" },
        text: { type: "string", maxLength: 200, description: "for point: words inside the target to highlight" },
        cell: { type: "object", properties: { row: { type: "string" }, col: { type: "string" } }, required: ["row", "col"], description: "for point: a table cell by row label and column header" },
        steps: { type: "array", maxItems: DRIVE_PLAN_MAX, items: { type: "object", properties: { op: { enum: DRIVE_OPS.filter((o) => o !== "plan") } }, required: ["op"] }, description: "for plan: the ops in order, each with its own fields" },
      },
      required: ["op"],
    },
    async handler(args) {
      // Passed as given: the host checks every field and answers bad-args.
      const req = Object.fromEntries(FIELDS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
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
