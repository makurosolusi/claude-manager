import { HostCallError } from "../host/host.client.ts";
import { toolError, toolOk, type McpTool } from "../mcp/mcp.server.ts";
import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { CAPTION_MAX, type Proof, type ProofArea } from "./proofs.types.ts";

// proof_share: the manager shows the owner a before/after picture or a video of finished work as one card in the chat.
// The host's tasks.proof.add holds the rules; the answer is the proof as one JSON line, which the card is drawn from.

export function proofTools(d: Pick<ToolDeps, "managerId" | "call">): McpTool[] {
  return [
    {
      name: "proof_share",
      description:
        "Show the owner proof of finished work as one card in this chat: `after` = a picture (png, jpg, webp) or video (mp4, webm, gif) file, `before` = the earlier picture of the same screen. " +
        "Without `before`, an earlier shot of the same page or the owner's own picture is used when there is one; `area` crops to the part that changed. " +
        "Take pictures in the owner's theme (dark if he uses dark); `before` and `after` share theme, size, language and data. " +
        "Open each picture yourself first: no secrets or personal data. Files must be in the project folder, the browser's shots or ~/.claude-manager/screenshots.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "integer", description: "The task number (the n of T-n)." },
          after: { type: "string", description: "Absolute or ~/ path of the picture or video." },
          before: { type: "string", description: "Absolute or ~/ path of the earlier picture; leave out to have one found, \"none\" for no earlier picture." },
          area: {
            type: "object",
            description: "Show only this part, in pixels of `after` (at least 40 a side); `before` of the same size is cropped alike.",
            properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
            required: ["x", "y", "width", "height"],
          },
          caption: { type: "string", maxLength: CAPTION_MAX, description: "One plain sentence in the owner's language: what he sees." },
        },
        required: ["task", "after", "caption"],
      },
      async handler(a) {
        if (!Number.isInteger(a.task)) return toolError("task must be a task number. Nothing was shared.");
        if (typeof a.after !== "string" || !a.after) return toolError("after is required: the path of the picture or video. Nothing was shared.");
        if (a.before !== undefined && (typeof a.before !== "string" || !a.before)) return toolError("before must be the path of a picture. Nothing was shared.");
        if (typeof a.caption !== "string" || !a.caption.trim()) return toolError("caption is required. Nothing was shared.");
        const args = { managerId: d.managerId, task: a.task as number, after: a.after, ...(a.before ? { before: a.before as string } : {}), caption: a.caption, ...(a.area === undefined ? {} : { area: a.area as ProofArea }) };
        try {
          return toolOk(JSON.stringify((await d.call({ verb: "tasks.proof.add", args })) as Proof));
        } catch (err) {
          // No reply is not a refusal: the host may have stored it, or still be working on it.
          if (!(err instanceof HostCallError)) return toolError(`no answer from the claude-manager host (${err instanceof Error ? err.message : String(err)}). It is not known whether the proof was shared: look at the chat before sharing it again.`);
          return toolError(`proof_share failed: ${err.message}`);
        }
      },
    },
  ];
}
