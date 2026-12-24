import { isAbsolute, resolve } from "node:path";
import { HostCallError } from "../host/host.client.ts";
import { toolError, toolOk, type McpTool } from "../mcp/mcp.server.ts";
import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { TG_CAPTION_MAX } from "./telegram.text.ts";
import { sendAnswer, TO_CENTRAL, type SendResult } from "./telegram.send.answer.ts";
import type { TelegramPhotoVerbs } from "./telegram.verbs.types.ts";

/** The MCP name of the screenshot tool, as the policy hook sees it. */
export const PHOTO_TOOL_NAME = "telegram_photo";

/** The MCP name of the video tool, as the policy hook sees it. */
export const VIDEO_TOOL_NAME = "telegram_video";

/** The MCP name of the text tool, as the policy hook sees it. */
export const SEND_TOOL_NAME = "telegram_send";

type PhotoResult = TelegramPhotoVerbs["telegram.photo"]["result"];

const photoAnswer = (r: PhotoResult): string =>
  r.status === "sent" ? `Sent to the owner as a ${r.as}.` : r.status === "to-central" ? TO_CENTRAL : `The owner was asked to tap Send (valid until ${r.expiresAt}); nothing more to do.`;

/** `telegram_photo`: the main manager sends the owner a screenshot (png, jpg, webp) from a default or owner-allowed folder. `telegram_send`: a short text. */
export function telegramTools(d: ToolDeps): McpTool[] {
  return [{
    name: PHOTO_TOOL_NAME,
    description:
      "Send the owner a screenshot on Telegram (png, jpg or webp, saved in ~/.claude-manager/screenshots, the browser's shots folder or a project folder; no setup needed). " +
      "Only the main manager session may use it; workers may not. It arrives as the picture itself (up to 10 MB, else as a file; 30 an hour), unless the owner chose to confirm each one; the caption is masked for secrets.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The image file; a relative path is read from the project folder" },
        caption: { type: "string", maxLength: TG_CAPTION_MAX },
      },
      required: ["path"],
    },
    async handler(args) {
      const raw = typeof args.path === "string" ? args.path.trim() : "";
      if (!raw) return toolError("path is required.");
      const path = isAbsolute(raw) ? raw : resolve(d.project ?? process.cwd(), raw);
      const caption = typeof args.caption === "string" ? args.caption : undefined;
      try {
        const r = (await d.call({ verb: "telegram.photo", args: { managerId: d.managerId, path, ...(caption ? { caption } : {}) } })) as PhotoResult;
        return toolOk(photoAnswer(r));
      } catch (err) {
        const why = err instanceof HostCallError ? err.message : err instanceof Error ? err.message : String(err);
        return toolError(`telegram_photo failed: ${why}`);
      }
    },
  }, {
    name: VIDEO_TOOL_NAME,
    description:
      "Send the owner a video on Telegram: a screen recording (mp4 or webm, e.g. from `claude-manager browser record`) or an animation (gif, webp), up to 50 MB, " +
      "saved in ~/.claude-manager/screenshots, the browser's shots folder or a project folder. Main manager session only; workers may not. " +
      "It arrives as the video itself (30 an hour with screenshots), unless the owner chose to confirm each one; the caption is masked for secrets.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The video file; a relative path is read from the project folder" },
        caption: { type: "string", maxLength: TG_CAPTION_MAX },
      },
      required: ["path"],
    },
    async handler(args) {
      const raw = typeof args.path === "string" ? args.path.trim() : "";
      if (!raw) return toolError("path is required.");
      const path = isAbsolute(raw) ? raw : resolve(d.project ?? process.cwd(), raw);
      const caption = typeof args.caption === "string" ? args.caption : undefined;
      try {
        const r = (await d.call({ verb: "telegram.video", args: { managerId: d.managerId, path, ...(caption ? { caption } : {}) } })) as PhotoResult;
        return toolOk(photoAnswer(r));
      } catch (err) {
        return toolError(`telegram_video failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  }, {
    name: SEND_TOOL_NAME,
    description:
      "Send the owner a short text on his linked Telegram, e.g. a test or a result; use it when he asks to test or send something to Telegram. " +
      "Main manager session only; workers may not. Secrets in the text are masked; at most 20 an hour, the same text once per 10 minutes. " +
      "With a Central, news he did not ask for goes in its next bundle. When Telegram is not linked it says what the owner does next, so pass that on.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "The message, a few short lines" } },
      required: ["text"],
    },
    async handler(args) {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (!text) return toolError("text is required.");
      try {
        const r = (await d.call({ verb: "telegram.send", args: { managerId: d.managerId, text, ...(d.project ? { cwd: d.project } : {}) } })) as SendResult;
        return toolOk(sendAnswer(r, text));
      } catch (err) {
        return toolError(`telegram_send failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  }];
}
