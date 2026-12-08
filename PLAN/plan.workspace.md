# Plan: Workspace (claude.ai-like GUI over Claude Code)

Status: waiting for owner approval. Date: 2026-12-03.

## Goal
Non-technical users chat with Claude Code (plain chat, a manager or a division) in a claude.ai-like page, in the local dashboard and the macOS app, with the same engine as the terminal. Manual mode: file explorer, Monaco editor, diff of every change with Undo.

## Decisions
1. **Engine:** reuse the host-owned manager chat (`claude -p` with stream-json, already shipping on `#/managers/<id>`: approvals, interrupt, model switch, replay, resume). No Agent SDK (non-MIT licence, bundles its own Claude Code binary, same protocol).
2. **Process model:** one conversation = one host child; reload reconnects to the existing WebSocket with replay; several tabs share a chat (first approval answer wins); counts toward `hostMaxManagers`.
3. **Approvals:** Protection matrix first (allow → no card, deny → "Blocked by Protection" row, ask → card with Allow / Deny / Always allow in this project). A matrix deny always wins.
4. **Stop:** Send turns into Stop; Esc stops.
5. **Attachments:** images (≤5 MB, ≤10 per message) staged under `~/.claude-manager/workspace/uploads/`; other files saved to the project's `uploads/` folder and mentioned in the message.
6. **Undo:** a hidden per-project git history ("shadow git") under `~/.claude-manager/workspace/<key>/shadow.git`, never touching the user's `.git`; snapshots before/after each turn, per worker task, and around manual edits; per-file and per-reply Undo with a 409 "Undo anyway" when the file changed since. Built-in Claude Code rewind rejected (misses Bash and subagent edits).
7. **File API safety:** root must be a known project folder (not home or `/`); paths confined to the root; symlinks followed for reads only inside the root; no writes into `.git`; text ≤2 MB in the editor; raw files with `nosniff` and a sandbox CSP; only raster images inline.
8. **Security:** same gate as manager chat writes (allowed Host, Origin, token, device pairing; loopback unless opted in).
9. **Monaco:** `monaco-editor` (MIT) built once and served from `/assets/monaco/*` (offline, works in the binary and the .app), as agent-market does. Diff via Monaco's DiffEditor.
10. **Long chats:** `content-visibility:auto` + existing "load earlier" paging.

## Terminal features missing in `-p` mode, and the GUI answer
`/login` → Sign in sheet (`claude auth status` / `claude auth login`) · terminal-only commands (`/theme`, `/terminal-setup`) → not needed · `/clear` → New chat · `/resume` → Recents · `/rewind` → Changes panel · `/permissions` → Protection page · Shift+Tab mode cycling → mode chip · `@` picker → mention from the file explorer.

## UX (claude.ai-like)
Route `#/workspace`, first in the nav. Left rail (New chat, project switcher, Recents), centre 760 px chat, right panel Files / Editor / Changes (closed by default). Empty state with greeting and starter chips; user bubbles right, Claude full-width markdown with Copy; thinking and tool rows collapsed into plain sentences; "3 files changed +12 −4" pill per reply; composer with attachment chips, drop overlay, agent / model / mode chips and a `/` menu. States: connecting, reconnecting, host down, not signed in, Claude Code missing, retrying, near usage limit, crashed. Accessibility: one live announcement per reply, labelled controls, 44 px targets; 375 px without horizontal scroll; native app accepts drops and the file picker.

## Phases
- **Step 0:** one logged-in Claude Code run in a temp project to capture four unverified wire fields as fixtures (permission suggestions, permission-mode ack, image user line, slash commands/skills, `/clear` session id).
- **Phase 1** (parallel): A host engine (suggestions + Always, meta fields, images, permission-mode) · B server (attachments, permission-mode, workspace roots/upload, path confinement, raw write guard) · C web chat page · D approval card Always button.
- **Phase 2:** E shadow-git snapshots + changes verbs · F files/changes API + Monaco assets · G tree, editor, diff, changes panel.
- **Phase 3:** Sign in sheet · native "Open Folder…" and file picker · idle stop/auto-resume of quiet chats.
- Docs: README Workspace section, CHANGELOG.

## Tester checklist
Send/stream/Stop and reload mid-stream · two tabs and approvals · Allow / Deny / Always (matrix deny still wins) · PNG drop and size refusal · slash menu (`/compact`, a skill, `/clear`) · model switch and plan mode · resume from Recents · path attacks refused, SVG/HTML downloads · edit/save/409 · Bash and worker edits appear in Changes and Undo works twice · keyboard-only, VoiceOver, 375 px, native drops.

## Risks
Unverified wire fields (Step 0; features hidden until confirmed) · Macs without Command Line Tools (git prompt; Changes shows guidance) · first snapshot of big projects (async, 3 s cap) · host slot limit · edits in worker worktrees out of scope. Rollback: remove the nav entry and route; shadow folders are safe to delete.

## Defaults pending owner confirmation
File APIs use the same gate as chat (paired devices allowed when the owner opted in) · files dropped into chat go to the project's `uploads/` · Step 0 runs one logged-in session (a few cents).
