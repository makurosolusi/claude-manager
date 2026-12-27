import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { imageTooLargeText, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES } from "../workspace.limits.ts";
import { stagingDir } from "./workspace.upload.ts";

// Uploads in parts (docs/plans/upload-resume-t2047.md): `?upload=<uuid>&offset=&size=` appends to `<uuid>.part` in the
// staging folder, so a dropped connection only costs the part on the way. The host's 24 h sweep removes abandoned ones.

/** The most one part may carry. */
export const UPLOAD_PART_BYTES = 64 * 1024;
/** The image's name in the too-large text when the page sent none (a pasted image). */
export const DEFAULT_IMAGE_NAME = "This image";
const REMEMBERED_MAX = 500;
const HTTP_CREATED = 201;
const HTTP_CONFLICT = 409;
const HTTP_TOO_LARGE = 413;
const HTTP_SERVER_ERROR = 500;

/** Finished (or finishing) uploads by id, oldest first: a last part sent again gets the same answer and makes no second file. */
const finished = new Map<string, Promise<object>>();

function whole(url: URL, key: string): number {
  const raw = url.searchParams.get(key) ?? "";
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n)) throw new CliError(`upload: ${key} must be a whole number, 0 or more`);
  return n;
}

/** Turns the complete `.part` into the real file. It stays for another try only when the server itself failed. */
async function complete(path: string, save: (bytes: Uint8Array) => Promise<object>): Promise<object> {
  try {
    const answer = await save(readFileSync(path));
    rmSync(path, { force: true });
    return answer;
  } catch (err) {
    if (err instanceof CliError && REASON_STATUS[err.reason] < HTTP_SERVER_ERROR) rmSync(path, { force: true });
    throw err;
  }
}

/**
 * One part of an upload: 200 `{ received }` until the last byte is in, then `save` runs on the whole file and its answer
 * goes out as 201. 409 `{ received }` when `offset` is not where the file ends. Nothing here awaits between reading that
 * length and appending, so two parts of one upload never mix.
 */
export async function uploadPart(url: URL, bytes: Uint8Array, chat: boolean, save: (bytes: Uint8Array) => Promise<object>): Promise<Response> {
  const raw = url.searchParams.get("upload");
  if (!isSafeSessionId(raw)) throw new CliError("upload: the upload id must be a UUID");
  const id = raw.toLowerCase();
  const offset = whole(url, "offset");
  const size = whole(url, "size");
  if (size === 0) throw new CliError(chat ? "image: empty body" : "upload: empty body");
  const max = chat ? MAX_IMAGE_BYTES : MAX_UPLOAD_BYTES;
  if (size > max) {
    const error = chat ? imageTooLargeText(url.searchParams.get("name") || DEFAULT_IMAGE_NAME, size) : `body exceeds ${max} bytes`;
    return Response.json({ error }, { status: HTTP_TOO_LARGE });
  }
  let done = finished.get(id);
  if (!done) {
    const end = offset + bytes.byteLength;
    if (end > size) throw new CliError(`upload: ${end} bytes sent for a file of ${size}`);
    const path = join(stagingDir(), `${id}.part`);
    const received = Bun.file(path).size; // 0 when there is none
    if (offset !== received) return Response.json({ error: `upload: ${received} bytes received, not ${offset}`, received }, { status: HTTP_CONFLICT });
    mkdirSync(stagingDir(), { recursive: true, mode: 0o700 });
    appendFileSync(path, bytes, { mode: 0o600 });
    if (end < size) return Response.json({ received: end });
    // Remembered before `save` starts: a repeat that arrives while it runs must wait for it, not save a second copy.
    done = Promise.resolve().then(() => complete(path, save));
    finished.set(id, done);
    done.catch(() => finished.delete(id)); // the error itself reaches the caller through `await done`
    if (finished.size > REMEMBERED_MAX) finished.delete(finished.keys().next().value!);
  }
  return Response.json(await done, { status: HTTP_CREATED });
}
