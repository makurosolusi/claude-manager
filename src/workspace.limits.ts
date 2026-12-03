// Upload limits the Workspace page and the server share (the web bundle cannot import the server module, which uses node:fs).

/** Largest file saved into a project folder. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
/**
 * Largest chat image. The model limit is on the base64 text: 10 MB on the Claude API but 5 MB on Amazon Bedrock
 * (platform.claude.com/docs/en/build-with-claude/vision, "Evaluate image size"). Base64 is 4/3 of the raw size, so the
 * raw cap that fits the lower limit is 3/4 of 5 MiB.
 */
export const MAX_IMAGE_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);
/** Most images on one message. */
export const MAX_ATTACHMENTS = 10;
