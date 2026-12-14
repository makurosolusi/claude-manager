import { isAbsolute, resolve } from "node:path";
import { HostCallError } from "../host/host.client.ts";
import { toolError, toolOk, type McpTool } from "../mcp/mcp.server.ts";
import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { TG_CAPTION_MAX } from "./telegram.text.ts";
import type { TelegramPhotoVerbs } from "./telegram.verbs.types.ts";

/** The MCP name of the screenshot tool, as the policy hook sees it. */
export const PHOTO_TOOL_NAME = "telegram_photo";

type PhotoResult = TelegramPhotoVerbs["telegram.photo"]["result"];

/** `telegram_photo`: the main manager sends the owner a screenshot (png, jpg, webp) from a folder the owner allowed. */
export function telegramTools(d: ToolDeps): McpTool[] {
  return [{
    name: PHOTO_TOOL_NAME,
    description:
      "Send the owner a screenshot on Telegram (png, jpg or webp, from a screenshot folder the owner allowed in Settings › Telegram). " +
      "Only the main manager session may use it; workers may not. The owner may have to tap Send first; the caption is masked for secrets.",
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
        return toolOk(r.status === "sent" ? `Sent to the owner as a ${r.as}.` : `The owner was asked to tap Send (valid until ${r.expiresAt}); nothing more to do.`);
      } catch (err) {
        const why = err instanceof HostCallError ? err.message : err instanceof Error ? err.message : String(err);
        return toolError(`telegram_photo failed: ${why}`);
      }
    },
  }];
}
