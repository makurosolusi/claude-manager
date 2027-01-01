# Video that plays at once, and an audio player (T-2734)

Status: decided 2027-01-01. Owner's words: "terus berputar tanpa ada yang bisa diperlihatkan perbaiki ini juga lalu tambahkan
fitur juga kamu bisa menunjukkan audio player seperti video player itu agar lebih fleksibel dengan opsi banyak".

## Cause

He opened the dashboard of the iMac from his laptop over the internet. The card fetched the whole 7.5 MB video before it
showed anything, without a still, progress or a limit, on a link shared with a remote screen. It was not broken, it never told
him and never had to wait: a player can start after the first second of sound and picture.

## What the trial showed (Chrome, 250 KB/s, 90 ms)

| | First picture | A page call beside 7 paused players |
| --- | --- | --- |
| The file as a plain media link | 0.5 s | no answer in 20 s: paused players keep all 6 connections, the whole dashboard stands still |
| The same link, each answer at most 1 MB | 0.5 s | answered |

So a plain link alone would have brought a worse fault. Two rules follow: **an answer is a piece**, and **one player at a time**
holds a link.

## Parts

### 1. Media link (server)

- `POST /api/files/media` `{ "path": "<absolute or ~/ path>" }` → `{ "url": "/api/files/media/<token>", "type": "audio/mp4", "size": 123 }`.
  Same guard as the serve route (page token, same origin, agents refused, only inside `allowedRoots`), and only audio and video types.
  404 when the file is gone.
- `GET /api/files/media/<token>`: no page token (a player cannot send one); the token is 32 random bytes bound to one real path and
  checked against the folders and the file again on every request. A `Range` is answered with at most 1 MB (206). Without a
  `Range`: the whole file (a download). Validators and `If-Range` as `files.download.range.ts`.
- Lives 60 s unopened, 30 min after each use, 6 h at most, 512 open links. Never logged or named in an error.

### 2. Audio as proof (host)

- `Proof.kind` gets `"audio"` with `tracks: ProofTrack[]` (1 to 5): `{ file, at, title?, ms?, wave? }`. `after` is the first track.
- `wave`: 48 letters `k` (silent) to `t` (loud), linear. No digits and no a to f: the secret masking hides a long run of either.
- `proof_share`: an audio file in `after`, or `tracks: [{ file, title }]` to compare several in one card.
- Stored without metadata; wav and flac become m4a (AAC 192 kbit/s). Video is stored with its index first (`+faststart`).
- The result line stays under 2,000 characters (the live preview cuts at 2,048): without room the waves are left out.

### 3. Players (page)

- `media.link.ts`: gets the link, gets a new one when it ran out and goes on at the same second, says gone, slow or failed.
- Video: the still stays until the first picture; what is loaded is shown; after 8 s without data a plain line and "Try again".
- Audio: play, pause, wave to seek, back and forward 10 s, time, speed 0.5 to 2, volume and mute, repeat, download, keyboard; several
  titled tracks in one card, the next one follows by itself. Speed and volume are remembered.
- One sounds at a time in the whole page. A player that had to stop gives its link back and keeps its second.
- The chat's file preview uses the same two players.

## Done when

A real page over a slow link (1.5 Mbit/s, 90 ms) shows the first picture or sound within 2 s, a page call answers beside several
paused players, and pictures of the card in dark and at phone width look right.
