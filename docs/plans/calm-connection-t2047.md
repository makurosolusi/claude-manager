# A dropped connection stays calm (T-2047, part 2)

## Why

The owner's words: he pastes a picture, "error satu page seperti kehilangan koneksi ... lalu page reload sendiri setelah muncul text peringatan error dimana mana" (errors all over the page as if the connection is lost, then the page reloads by itself).

Reproduced on 3.34.0 over one shared pipe, as he has it (one ssh tunnel carries the live socket, reads, page code and uploads). When the pipe dies, about 13 reads fail at once and every part of the page shows its own error, about 10 in all. "does not answer" was still up 41 s after the line was back, because cards read again only every 30-60 s. Two self-reloads were caught: page code cut in the middle of its download reloads the page although the build is the same, and a newer build reloads a hidden or idle tab. The second is a real update and stays; part 1 already holds it during an upload.

## Goal

A dropped connection shows one calm sign, what was on screen stays, and everything is current again within seconds after the line is back. No reload because of a blink.

## A. Reads outlive the drop (one place, not twenty)

Every API read goes through `window.fetch` (`src/web/main.tsx`), so the fix is there and no component changes.

1. New `src/web/lib/line.ts`: whether the line to the dashboard is lost, and since when. Lost starts with a read nobody answered, or the live socket dropping. While lost, one probe (`GET /api/session`, not through the queue, 10 s limit) runs at once and then after 1, 2, 3, 3 … s, also at once on `online` and on the tab becoming visible. Any answer, whatever its status, ends it.
2. `holdingFetch(inner, line)`, between the queue and the device gate: a GET of `/api/…` that nobody answered (fetch rejects, not aborted) is held, not failed. When the line is back it is asked again through the queue. The caller sees only a slow answer. A held read takes no turn in the queue.
3. A JSON answer cut in the middle of its body counts as unanswered too.
4. The caller's abort ends a held read at once with the abort reason.
5. A read that is rejected 3 times while the probe was answered in between is not the line's fault: the caller gets the error, as today.
6. Never held: writes, `keepalive`, `/api/session` (the probe and the update screens rely on its failing), `/api/remotes/events`, anything that is not our own `/api/`.
7. An error the server itself answers with (4xx, 5xx, the 503 of a stopped service) is unchanged and at once.

## B. One sign

1. The sign shows only when the line has been lost for 1.5 s; a shorter blink shows nothing.
2. In a chat: the existing yellow `ReconnectingStrip`, for the socket's drop as today and also for a lost line.
3. Status bar, on every page: "Reconnecting…" / "Menyambung lagi…" in the warning tone, in place of "Degraded · Sync failed". Never red for a lost line.
4. On a phone (no status bar) the top bar's chip says the same on pages other than a chat.
5. The words for a server that really answers with an error stay as they are.

## C. Page code

1. A page whose code did not load keeps "Loading…" (quiet parts keep drawing nothing) and is loaded again after 1, 2, 4, 8, 15, 15 … s until it is there.
2. With the server reachable, the same build and the third failure in a row: the browser remembers the failure. Only then "This page did not load." with Try again, and the reload at a safe moment, once per build, as today.
3. A different build: the banner and the reload at a safe moment, as today.
4. The first load: when the page's own script or style sheet did not arrive, the page is blank and nothing can be lost. A small inline script says "Reconnecting…", asks for `/` every 2 s and reloads once it answers; after 5 reloads in a row it stops and offers Reload.

## Wrong if

- An error appears first and is then taken away.
- Old content disappears or turns into a skeleton while the line is lost.
- The page is current only after the next 30-60 s round.
- A real server error is swallowed or shown late.
- A write is sent twice.
- The page reloads although the build is the same and the code could be loaded again.
