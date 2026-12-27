# Uploads that survive a bad link (T-2047)

## Why

The owner views the dashboard from his laptop through an ssh tunnel over a link that loses packets. A picture of 100-400 KB crept, the connection dropped, and the chip ended in "The upload did not reach the dashboard." with no way on.

Measured on 3.34.0 in a separate copy: the server takes a 3 MB picture in 8 ms; 130 KB at 20 KB/s takes 6.5 s and works; one cut in the middle fails the whole upload for good. The server is fine. Resume and retry are missing.

## Protocol

`POST /api/workspace/upload`, the existing query plus `upload=<uuid>&offset=<n>&size=<total bytes>`. The body is the bytes from `offset`. Without `upload` the route works exactly as before (pages that are already open, other callers).

1. A part is at most 64 KB; the server refuses more. The page sends one part at a time over all its uploads, because the live chat shares the same line. It starts with 16 KB, doubles after an answer within 1 s, and halves after more than 3 s or a stall, down to 8 KB.
2. The server appends to `<uuid>.part` in the staging folder, mode 0600. That name can never be taken for a finished image, and the existing 24 h sweep removes it.
3. A part that isn't the last answers 200 `{ received: <bytes so far> }`. With the last byte in: the same checks and the same 201 answer as before (`{ id }` for a chat picture, `{ path, name, bytes, tracked }` for a project file), then the `.part` file is removed.
4. An `offset` that isn't what the server has answers 409 `{ received: <bytes it has> }` (0 when it has nothing). The page goes on from there; this is how it resumes, also after the dashboard restarted.
5. The last part sent twice (its answer was lost) makes no second file: the finished answer is remembered per upload id for at least 10 minutes, in memory, bounded in number.
6. `size` is checked on the first part against the existing limits with the existing sentences, before bytes are stored. A part that goes past `size`, a bad uuid, or an offset or size that is negative or no integer: 400. Ids are validated as UUIDs before they touch a path.
7. Two parts of one upload arriving at the same time never mix or double bytes: one gets the 409.
8. A 50 MB project file is not held in memory again for every part.

## Page

1. On a network error, 30 s without progress (abort the request), or 502/503/504: wait as `RETRY_MS` in `src/web/lib/rec.upload.ts` (1, 2, 4, 8, 15, 15 … s) and send again from what the server has. No end to the tries while the chip is there. `onWake` retries at once.
2. 403 (the dashboard restarted, new token): load the session again once and go on; a second 403 in a row is a real failure. Any other 4xx is final and shows the server's sentence.
3. Removing the chip, and undoing or replacing a drawing, aborts the request and stops the tries (`uploadFile` takes an optional AbortSignal). `whileUploading` is released.
4. `Attachment` stays `status: "uploading"` with its real progress, which never jumps back, and gets a flag while it waits. The chip then says "Connection lost. Trying again…" / "Koneksi putus. Dicoba lagi…" with the bar still there; no red, no button. It turns back by itself. The Files tree row shows the same.
5. Send stays disabled while uploading.
6. The page never reloads itself for a new version while an upload runs (`BuildWatch.safe`).

## Wrong if

- The whole picture is repeated from the start instead of the missing bytes.
- Progress reaches 100% and then hangs.
- A failed upload leaves a half file that can be sent as a picture.
- The chip turns red while it is still trying.
