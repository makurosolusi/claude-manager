# Notification sounds (owner order 2026-12-10)

Owner: "add a feature to change the notification sound when asking for confirmation, at turn end, and when all tasks are done."

## Today
- claude-manager plays no sound. `notifyCommand` (config) runs a user command on approval/turn_end only when no dashboard client watches.
- The owner hand-wrote two hooks in `~/.claude/settings.json`: `Notification` → `afplay ~/.claude/sounds/confirm.mp3`, `Stop` → `afplay ~/.claude/sounds/end-turn.mp3`. They play for every Claude Code session on the machine.

## Goal
Three events, each with its own sound or off, chosen in Settings (dashboard) or the CLI, played on the machine that runs Claude:
| event id | when | Claude Code hook |
|---|---|---|
| `confirm` | Claude asks for permission/confirmation | `Notification`, matcher `permission_prompt` |
| `turn_end` | a main session's turn ends while work remains | `Stop` |
| `all_done` | a main session's turn ends and none of its workers (subagents) or background tasks are still running | `Stop` (same hook decides; plays `all_done` INSTEAD of `turn_end`) |
Subagent stops never play a sound.

## Design
- **One managed hook command**: `claude-manager hook sound <confirm|stop>` installed by `claude-manager install` like the other managed hooks (same dedupe/uninstall path). It reads config, decides the event, starts the player detached, and exits at once (budget: well under 100 ms; never blocks or fails Claude; errors go to the existing hook log, never stdout).
- **all_done decision**: from the Stop payload's session id, ask the existing worker ledger (src/host/workers.ledger.ts / terminal.workers.ts, whatever the statusline/`workers status` already use) whether any worker or background task of that session is still running. Unknown → `turn_end`.
- **Config** (new keys, Settings group "Sounds"): `soundConfirm`, `soundTurnEnd`, `soundAllDone` = sound id or `null` (off); `soundVolume` 0–1 (default 0.7). Defaults: all `null` (feature off) so nobody is surprised by new noise.
- **Sound ids**: `system:<Name>` (macOS `/System/Library/Sounds/*.aiff`; Windows `C:\Windows\Media\*.wav`; Linux freedesktop sounds if present) or `custom:<file>` for files in `~/.claude-manager/sounds/` (mp3/wav/aiff/m4a, ≤ 5 MB). Unknown/missing file → silently skip and log once.
- **Players**: macOS `afplay -v <vol>`; Windows PowerShell WPF `System.Windows.Media.MediaPlayer` (mp3 + wav), hidden window; Linux first found of `paplay`, `pw-play`, `aplay` (wav), `ffplay -nodisp -autoexit`. Detached, no console window, output ignored.
- **CLI**: `claude-manager sounds` (list events and current sounds) · `sounds list` (available sounds) · `sounds set <event> <sound|off>` · `sounds volume <0-1>` · `sounds test <event|sound>` · `sounds add <file>` (copy into the sounds dir, print its id) · `sounds adopt` (see migration). Guide topic `sounds`.
- **API** (dashboard): `GET /api/sounds` → `{ events: { confirm, turn_end, all_done }: string|null, volume, available: [{ id, label, kind: "system"|"custom" }], legacy: [{ event: "Notification"|"Stop", file, index }] }` · `PUT /api/sounds` `{ event, sound: string|null }` or `{ volume }` · `POST /api/sounds/test` `{ event }` or `{ sound }` · `POST /api/sounds/upload` (multipart `file`) → `{ id }` · `POST /api/sounds/adopt` → result. Same auth/CSRF guard as other write APIs.
- **Settings UI**: group "Sounds": one row per event (label, select with Off / system sounds / custom sounds, ▶ test button), volume slider, "Add sound…" upload. If `legacy` is non-empty: a notice "You already play sounds with your own hooks (confirm.mp3, end-turn.mp3). Use them here and remove the old hooks?" with an **Adopt** button.

## Migration (`sounds adopt`)
Detects hooks in the user's Claude settings whose command runs `afplay`/`paplay`/`aplay` on `Notification` or `Stop`. Adopt = back up settings.json (existing backup helper), copy each referenced sound file into the sounds dir, set `soundConfirm` (from Notification) and `soundTurnEnd` + `soundAllDone` (from Stop) to them, remove exactly those hook entries, keep everything else byte-for-byte. Without adopt, `doctor` warns "sounds would play twice" when both are active.

## Out of scope (later)
- Sound in the browser/Mac app for a remote machine (noc-1 case).
- Per-project or per-agent sounds.

## Tests
Event decision (confirm / turn_end / all_done / unknown → turn_end / subagent → none), sound id resolution and missing file, player argv per platform, hook install/uninstall idempotent, adopt on a fixture settings.json (only the afplay entries removed, backup written), API validation (bad event, bad id, oversize upload), CLI set/test with a fake player. Temp HOME only.
