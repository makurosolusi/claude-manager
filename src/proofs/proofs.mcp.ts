import { HostCallError } from "../host/host.client.ts";
import { toolError, toolOk, type McpTool } from "../mcp/mcp.server.ts";
import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { CAPTION_MAX, TRACK_TITLE_MAX, TRACKS_MAX, type Proof, type ProofArea, type ProofShareArgs } from "./proofs.types.ts";

// proof_share: the manager shows the owner a before/after picture, a video or sound of finished work as one card in the chat.
// The host's tasks.proof.add holds the rules; the answer is the proof as one JSON line, which the card is drawn from.

/** The live preview of a step cuts at 2,048 characters, and a cut line draws no card. */
const LINE_MAX = 2000;

/** The result line of `proof`, without the waves when it would be too long (the row keeps them). */
export function proofLine(proof: Proof): string {
  const whole = JSON.stringify(proof);
  if (whole.length <= LINE_MAX || !proof.tracks) return whole;
  return JSON.stringify({ ...proof, tracks: proof.tracks.map(({ wave: _, ...t }) => t) });
}

export function proofTools(d: Pick<ToolDeps, "managerId" | "call">): McpTool[] {
  return [
    {
      name: "proof_share",
      description:
        "Show the owner proof of finished work as one card in this chat: `after` = a picture (png, jpg, webp), video (mp4, webm, gif) or sound (mp3, m4a, wav, ogg, oga, aac, flac) file, `before` = the earlier picture of the same screen. " +
        "Without `before`, an earlier shot of the same page or the owner's own picture is used when there is one; `area` crops to the part that changed. " +
        "Take pictures in the owner's theme (dark if he uses dark); `before` and `after` share theme, size, language and data. " +
        "Open each picture yourself first: no secrets or personal data. Files must be in the project folder, the browser's shots or ~/.claude-manager/screenshots.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "integer", description: "The task number (the n of T-n)." },
          after: { type: "string", description: "Absolute or ~/ path of the picture, video or sound; leave out with `tracks`." },
          tracks: {
            type: "array", minItems: 1, maxItems: TRACKS_MAX,
            description: "Several sounds to compare, each with a short title in the owner's language.",
            items: { type: "object", properties: { file: { type: "string" }, title: { type: "string", maxLength: TRACK_TITLE_MAX } }, required: ["file"] },
          },
          before: { type: "string", description: "Absolute or ~/ path of the earlier picture; leave out to have one found, \"none\" for no earlier picture." },
          area: {
            type: "object",
            description: "Show only this part, in pixels of `after` (at least 40 a side); `before` of the same size is cropped alike.",
            properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
            required: ["x", "y", "width", "height"],
          },
          caption: { type: "string", maxLength: CAPTION_MAX, description: "One plain sentence in the owner's language: what he sees." },
        },
        required: ["task", "caption"],
      },
      async handler(a) {
        if (!Number.isInteger(a.task)) return toolError("task must be a task number. Nothing was shared.");
        if (a.tracks === undefined && (typeof a.after !== "string" || !a.after)) return toolError("after is required (the path of the picture, video or sound), or tracks. Nothing was shared.");
        if (a.before !== undefined && (typeof a.before !== "string" || !a.before)) return toolError("before must be the path of a picture. Nothing was shared.");
        if (typeof a.caption !== "string" || !a.caption.trim()) return toolError("caption is required. Nothing was shared.");
        const args = { managerId: d.managerId, task: a.task as number, ...(a.after === undefined ? {} : { after: a.after as string }), ...(a.tracks === undefined ? {} : { tracks: a.tracks as ProofShareArgs["tracks"] }), ...(a.before ? { before: a.before as string } : {}), caption: a.caption, ...(a.area === undefined ? {} : { area: a.area as ProofArea }) };
        try {
          return toolOk(proofLine((await d.call({ verb: "tasks.proof.add", args })) as Proof));
        } catch (err) {
          // No reply is not a refusal: the host may have stored it, or still be working on it.
          if (!(err instanceof HostCallError)) return toolError(`no answer from the claude-manager host (${err instanceof Error ? err.message : String(err)}). It is not known whether the proof was shared: look at the chat before sharing it again.`);
          return toolError(`proof_share failed: ${err.message}`);
        }
      },
    },
  ];
}
