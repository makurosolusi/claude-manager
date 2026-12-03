// Upload limits the Workspace page and the server share (the web bundle cannot import the server module, which uses node:fs).

/** Largest file saved into a project folder. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
/** Largest chat image. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Most images on one message. */
export const MAX_ATTACHMENTS = 10;
