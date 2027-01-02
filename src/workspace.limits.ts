// Upload limits the Workspace page and the server share (the web bundle cannot import the server module, which uses node:fs).
import { words } from "./lang/lang.ts";

/** Largest file saved into a project folder. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
/**
 * Largest chat image. The model limit is on the base64 text: 10 MB on the Claude API but 5 MB on Amazon Bedrock
 * (platform.claude.com/docs/en/build-with-claude/vision, "Evaluate image size"). Base64 is 4/3 of the raw size, so the
 * raw cap that fits the lower limit is 3/4 of 5 MiB.
 */
export const MAX_IMAGE_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);
/** Largest image a tool result may carry: the same base64 reasoning as MAX_IMAGE_BYTES against the Claude API's 10 MiB limit. */
export const MAX_TOOL_IMAGE_BYTES = Math.floor((10 * 1024 * 1024 * 3) / 4);
const MIB = 1024 * 1024;
const mb = (bytes: number): string => `${Number((bytes / MIB).toFixed(2))} MB`;
const comma = (s: string): string => s.replace(".", ",");
const SAY = words(
  { tooLarge: (name: string, size: string, max: string) => `${name} is ${size} MB; chat images can be at most ${max} (the model's limit).` },
  { tooLarge: (name, size, max) => `${name} berukuran ${comma(size)} MB; gambar di chat paling besar ${comma(max)} (batas model).` },
);
/** "X is 6.2 MB; chat images can be at most 3.75 MB (the model's limit)." The host never sets a language, so it reads English there. */
export const imageTooLargeText = (name: string, bytes: number): string => SAY().tooLarge(name, (bytes / MIB).toFixed(1), mb(MAX_IMAGE_BYTES));
const SHRINK = words(
  { failed: (name: string, size: string) => `${name} could not be made small enough to send (${size} MB).` },
  { failed: (name, size) => `${name} belum bisa dikecilkan sampai cukup untuk dikirim (${comma(size)} MB).` },
);
/** What the page says when it cannot scale a picture down far enough. */
export const imageNotShrunkText = (name: string, bytes: number): string => SHRINK().failed(name, (bytes / MIB).toFixed(1));
/** Most images on one message. */
export const MAX_ATTACHMENTS = 10;
