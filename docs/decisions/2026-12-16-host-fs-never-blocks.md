# Bug and decision: the host must never block on a filesystem call it does not control (2026-12-16)

Status: open, being fixed on `fix/fs-never-blocks-host`. Holds the release.

## Symptom
On 2026-12-16 the office host stopped answering about 20 times (01:09–02:05Z, 03:50–05:01Z). Autopilot correctly killed and restarted it after 120 s each time, and every manager and worker running under it died. Later the full test suite hung the same way.

## Evidence
- `sample` of the frozen host and of the hung `bun test`: the main thread sat in `openat` for the whole sample.
- The breadcrumb named the paths: `~/Library/Containers/com.apple.notificationcenterui/Data` (host) and `/home` (the dashboard folder picker browsing `/`).
- The TCC log shows a prompt "claude-manager would like to access data from other apps" from 04:53Z that nobody answered (the screen was locked). `ls` of that folder and `realpathSync.native("/home")` hung outside claude-manager too, while `/bin/realpath /home` returned at once.

## Root cause (a design bug, not a path bug)
The host and server main thread make synchronous filesystem calls (`realpath`, `open`, `stat`, `readdir`) on paths they do not control: folders the owner picks, `/` in the folder picker, other projects' working folders, macOS-protected app folders. On macOS such a call can block forever: a TCC privacy prompt nobody can answer, an autofs trigger like `/home`, a dead network mount, or a FIFO with no writer. One blocked call freezes the whole single-threaded host.

## Stopgaps already merged (not the fix)
- Every `realpathSync` goes through `src/storage/path.real.ts`.
- Protected folders (Library/Containers, Group Containers, Mobile Documents) and autofs points are never looked up.
- A breadcrumb records the last path and its caller; autopilot saves a stack sample before it kills a frozen host.

A deny-list only covers paths we already know, so the real fix is below.

## Decision: the permanent fix
1. `src/host/fs.safe.ts` is the only way host and server code touch a path outside the claude-manager home and the project roots it owns. It runs `lstat`/`readlink`/`readdir` off the main thread with a hard timeout (about 2 s), never `open()`s unknown paths, returns `{ ok: false, reason: "unavailable" }` on timeout, and caches a timed-out path for a minute.
2. Every blocking call on foreign paths in host and server goes through it (folder picker, project resolution, git/board probes, transcript readers on foreign folders).
3. Guardrails: a grep test with an allowlist that forbids `realpathSync`/`openSync` on variable paths outside `fs.safe.ts`; a regression test with a FIFO that has no writer and a slow path, proving event-loop lag stays under 200 ms.
4. The watchdog stays, plus one deduplicated, plain alert when a probe times out: which folder, probably waiting for a macOS privacy decision, what to click.
5. Doctor detects a pending macOS privacy prompt and says in one line what to click; the Telegram milestone mentions it.
6. Autopilot: check whether a forced restart of a frozen host can keep managers and workers alive through the handoff; fix it, or record the limit here.
