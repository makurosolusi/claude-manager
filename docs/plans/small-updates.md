# Small updates

Owner, 2026-12-24: the heaviest part of the app is the update, "karena harus mendownload 100mb lebih"; "ya" to downloading only what changed, ahead of time, so pressing Update only restarts.

**Goal:** an ordinary update downloads 3 to 5 MB instead of 120 to 146 MB, and is already on the computer when the owner presses Update.
**User's part:** nothing. No setting, no question. When anything about the small way fails, the full file is downloaded as today.

## Measured (2026-12-24, avg piece 32 KB, zstd 19)

| from → to | download |
|---|---|
| macOS 3.31.0 → 3.31.1 | 3.25 MB |
| macOS 3.30.0 → 3.31.1 | 3.03 MB |
| macOS re-signed local build → 3.31.1 | 3.76 MB |
| macOS 3.22.0 → 3.31.1 (9 releases) | 9.6 MB |
| Windows 3.31.0 → 3.31.1 | 2.78 MB |
| macOS 3.20.1 → 3.31.1 (Bun 1.4.2 → 1.4.5, engine changed) | 48 MB |
| full file today | 120.3 MB (macOS arm64), 146 MB (Windows x64) |

Cutting and hashing the installed file takes about 0.3 s. GitHub release assets answer `Range` with 206. Linux: not measured.

## Why pieces and not a patch

`zstd --patch-from` is smaller (1 to 2 MB) but needs the old file byte for byte. On macOS the installed file is signed again after the download (`signLocal`), and a patch exists only for the pairs we make. Pieces compare content, so any installed version, signed or built locally, reuses what it has. One extra asset per platform serves every old version.

## Format: `claude-manager-<os>-<arch>[.exe].parts`

One asset per platform. All integers little endian.

- Bytes 0..7: magic `CMPARTS1`. Bytes 8..11: length of the packed index (u32). Bytes 12..15: 0.
- Packed index: zstd of a table: u32 count, u64 total raw length, 32 bytes sha256 of the whole raw file, then per piece: 16 bytes (first half of the piece's sha256), u32 raw length, u32 packed length. A piece's offset is the sum before it.
- Then the pieces, each packed by itself (zstd level 19), in file order.

Cutting: content-defined with a fixed 256-entry gear table made from a constant seed; average 32 KB, min 8 KB, max 128 KB. The cut rule belongs to the magic: another rule is another magic.

## Trust

Unchanged: the rebuilt file's sha256 must equal the entry of the **full** asset in `SHA256SUMS`, checked before chmod, signing and the swap. The sha256 in the index is never the proof. Pieces are also checked one by one, so a bad piece is found early. The reader refuses impossible numbers (count, raw length above 400 MB, piece above 128 KB, index above 4 MB) before it allocates. `get()` keeps its host and redirect rules for the range requests.

## Part A: format, release asset, updater

- `src/update/parts.format.ts`: cut, write, read index, plan (which pieces are here, which byte ranges to fetch; ranges closer than 64 KB are joined). Pure; no network.
- `src/update/parts.fetch.ts`: index by one range request (first 256 KB, more when the index is longer), ranges (at most 4 at once), rebuild into the temp file while hashing. Any failure throws one plain reason.
- `src/update/update.service.ts`: `downloadVerified` tries the parts when a base file is given and the release lists the `.parts` asset, else or on failure the full file. The step line says the real size: "Downloading the changes (3.1 MB of 120 MB)". A failure logs why and goes on with the full file by itself.
- `scripts/build.parts.ts` plus `release.yml`: after `build:all`, before Checksums, one `.parts` per binary; then each is rebuilt from nothing and compared with its binary before it is uploaded (`claude-manager-*` already covers checksums and upload).
- The engine-change case: the same way, 48 MB instead of 120.

## Part B: ready ahead of time

- The update tick (`dashboard.update.tick.ts`), with automatic updates on, prepares a newer release as soon as it is seen: rebuilt, checked and kept as `~/.claude-manager/updates/<asset>-<tag>`. Preparing is not installing: the 24-hour wait and the "chats are busy" rule stay as they are.
- Update pressed (or automatic): the prepared file is checked against `SHA256SUMS` again, then used without a download. Older prepared files are removed.
- Visible: the update card says "Downloading 3.1 MB" while it runs and "Ready: installing only restarts the app" when done, in the owner's language. A failed preparation is said in the card with the reason and tried again after 1 hour, then 6, then every 24 hours (a newer release starts afresh); the button works as today.
- Automatic updates off: nothing is downloaded ahead; the button downloads the small way.

## Not in scope

`install.sh` and `install.ps1` (a first install has nothing to reuse). Shrinking the engine itself.

## Honest limits

The first small update is the one **after** the release that ships this: an older app does not know the pieces. A new Bun version makes that one update about 48 MB. Linux is measured in CI by the release step's printed sizes.
