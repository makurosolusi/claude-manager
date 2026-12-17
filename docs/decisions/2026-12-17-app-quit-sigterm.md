# Decision: closing an app from the dashboard is Show plus SIGTERM, not Apple Events (2026-12-17)

Status: decided by the owner's deputy; built on `feature/memory-advisor-bc`.

## Context
The Machine page lists apps using memory (read-only). The owner wants to close an idle one from the same page.

## Decision
- **Show** runs `open -b <bundleId>` as an argument list. The app comes forward and the owner saves and presses Cmd+Q. No data-loss risk.
- **Quit** sends SIGTERM to the app's main pid only. Never a process group, never the helpers, never matched by name (no `pkill`, no `killall`).
- **Force quit** (SIGKILL) only after a quit was ignored for 10 s, and only with a second confirmation.
- No Apple Events and no `NSRunningApplication.terminate`. Sources disagree on whether they raise a one-time Automation permission prompt, and this feature must add no macOS permission.

## Why SIGTERM is acceptable
A plain SIGTERM skips Cocoa's ask-to-save step (`applicationShouldTerminate:`) unless the app installs its own handler, so unsaved work may be lost. That is why Show comes first and the Quit dialog says so.

## Guards
- Owner only, this computer only: an agent caller gets 403, then the write guard, then `isLocal` (same order as the reveal route). The body must carry `confirm: true`.
- Identity is asn + pid + startedAt + bundle id, rechecked on a fresh scan right before the signal. Any difference refuses.
- Protected apps (remote access such as Chrome Remote Desktop, ssh hosts, terminals, the Claude app, claude-manager itself, system apps, the front app) are refused again at quit time, not only when listed.
- Every attempt, refusals included, is one audit line (`app-quit:<mode>`, bundle id and pid, no titles, no arguments).
- Tests inject the signal function and use fake rows; no test signals a real app.

## Telegram alert
When a worker launch is held because memory is the limit (`memoryBound` in `worker.governor.ts`), the governor records the hold in `host/workers/<manager>.held.json`. The host checks once a minute; a memory-bound hold that has lasted 10 minutes and still binds sends one Telegram alert per episode. It carries no close button: closing is done only on the dashboard, on this computer. To change the delay, hand-edit `telegram.memoryAlertMin` (whole minutes, 1 to 15: an episode ends after 15 quiet minutes, so a longer delay could never fire) in config.json; there is no setup step and no CLI key.

## Rollback
Revert the merge. Nothing is stored except an in-memory note of a quit the app ignored (forgotten on host restart).
