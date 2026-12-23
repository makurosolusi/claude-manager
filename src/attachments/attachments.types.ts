// Chat image references shared by the host, the server and the web page (no node imports: the web bundle uses this file).

/** One image of a message or a tool result, as the chat shows it. Never carries the bytes: the page fetches `attachmentUrl(key)`. */
export interface AttachmentRef {
  /** The sha256 of a stored image, or a transcript key (`transcriptKey`) for an image only the transcript holds; absent when it cannot load. */
  key?: string;
  /** `image/png`, `image/jpeg`, `image/gif` or `image/webp`. */
  mime: string;
  /** File name the owner attached; absent for pasted images, tool screenshots and older messages. */
  name?: string;
  /** Size in bytes (estimated from the base64 length for transcript images). */
  size?: number;
  /** Why the image cannot be shown (the page shows this on a placeholder instead of dropping it). */
  missing?: string;
  /** Index of the image in its message (or tool result), which names it for Delete; set by the history read, as a gap can make it differ from the position. */
  idx?: number;
  /** The host sent it along from an earlier message, ahead of this one's own images: it has no number here. */
  earlier?: boolean;
  /** Set when the owner deleted this image: the trash batch that can restore it and when (ms since the epoch) the file is purged for good. */
  deleted?: { batch: string; until: number };
}

/** One stored image in a chat's attachment list (newest first): who sent it and when. */
export interface AttachmentItem extends AttachmentRef {
  key: string;
  /** Message uuid (an owner image) or tool call id (a tool's image). */
  uuid: string;
  /** Index of the image in its message; with `uuid` it names the image for Delete. */
  idx: number;
  kind: "user" | "tool";
  /** "loopback", a paired device id, or "tool". */
  by: string;
  /** When it was stored, ms since the epoch. */
  at: number;
}

export const ATTACHMENTS_API = "/api/attachments";
/** Where the page loads an image; `"thumb"` asks for the small preview. */
export const attachmentUrl = (key: string, size?: "thumb"): string => `${ATTACHMENTS_API}/${encodeURIComponent(key)}${size ? `?size=${size}` : ""}`;
export const SHA256_KEY = /^[0-9a-f]{64}$/;
/** `t.<session id>.<line byte offset>.<image index in the line>`: an image read straight from a transcript line. */
export const TRANSCRIPT_KEY = /^t\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(\d+)\.(\d+)$/i;
export const transcriptKey = (sessionId: string, offset: number, n: number): string => `t.${sessionId}.${offset}.${n}`;

/** Placeholder reasons the page shows. */
export const MISSING = {
  removed: "This image was removed from this computer.",
  tooLarge: "This image is too large to keep.",
  unreadable: "This image could not be read.",
  trashed: "This image is in the trash: every chat that showed it was deleted.",
  deleted: "You deleted this image.",
} as const;

/** The server's answer for an image that cannot load; a trashed one says which trash batch and chats (session ids) hold it. */
export interface ImageFailure { error: string; reason?: "trashed"; batch?: string; sessions?: string[] }
