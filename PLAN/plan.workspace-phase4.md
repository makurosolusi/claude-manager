# Workspace phase 4: web terminal, autosave, preview and suggestions (owner order 2026-12-11)

Owner's request: add web preview for HTML, React and other projects, with everything transparent, notified and marked. Make it smart with suggestions. Add autosave on edit and a web terminal. Libraries may be added.
Owner's standing rule: smart defaults, few settings, no security limits without a real case.

Architect findings: Monaco 0.58 and xterm 6 already load at runtime and are never bundled, and PTYs use `Bun.spawn({terminal})` (`src/host/pty.process.ts`). **No new dependencies are needed.**

Owner questions, decided by the manager under the simplicity rule:
- Phone development is on hold by owner order (2026-12-11), and the phone pairing menu is hidden. Workspace shells and previews accept **loopback only**, with no paired-device path.
- A dev-server tab ends when its command exits. That gives reliable crash detection.

## Decisions
1. **Editor:** keep Monaco and xterm. `EditorHandle` gains `replaceKeepingUndo(text)` (`pushEditOperations`) and `revealLine(n)`. Today Reload remounts the editor and loses undo (`workspace.editor.tsx:190`).
2. **Preview isolation:** each preview target gets its own `Bun.serve({hostname: access.bind, port: 0})`, so it has a separate origin from the dashboard. Access uses the existing `checkAccess` with `allowlists(settings, bind, previewPort)`. The iframe sandbox is `allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads`.
3. **Proxy:** Bun fetch plus a WebSocket pipe.
   - Rewrite Host and Origin to the target, so Vite allowedHosts and Next allowedDevOrigins accept it.
   - Forward `sec-websocket-protocol`.
   - Drop `content-encoding`, `content-length`, `x-frame-options` and CSP `frame-ancestors`.
   - Inject `/__cm/preview.js` into HTML responses.
   - Try 127.0.0.1 first, then [::1].
4. **Shells:** they run in the dashboard process and reuse `PtyProcess`, keyed `sh-<id>`.
   - Spawn `[SHELL||/bin/zsh, -l]` with cwd set to the root, `COLORTERM=truecolor`.
   - Task tabs run `[SHELL, -lc, command]`.
   - A 256 KiB ring buffer gives a snapshot on resubscribe.
   - Close sends `signalGroup(pid, SIGHUP)`, then `pty.stop()`.
   - Shells die when the dashboard restarts. That is accepted.
5. **Access:** loopback only while phone development is on hold. A read-only dashboard gets 403.
6. **Watcher:** `fs.watch(root, {recursive:true})`, reference-counted per root, debounced 150 ms. Ignore `.git`, `node_modules`, `dist`, `.next`, `build` and `.turbo`. If it errors, log one warning and carry on without file events.
7. **Autosave:**
   - 800 ms debounce, plus a flush on blur, tab switch, panel close and pagehide (keepalive fetch, ≤64 KiB).
   - Uses the existing etag/If-Match flow (`workspace.files.api.ts:50-56`).
   - A burst of saves becomes one Changes entry: send the header `X-CM-Autosave: <editId>`, mark "before" on the first save and "after" 15 s after the last.
8. **Suggestions:** pure local rules, no LLM. "Ask Claude to fix" fills the chat box using the existing insert hook (`workspace.page.tsx:57,156`); the owner presses send.

## API
REST, all with `?root=<id>`. GETs use `checkRead`, writes use `checkWrite`. Windows returns 501 `unsupported`.
- `GET /api/workspace/shells` → `{items: ShellInfo[]}`
- `POST /api/workspace/shells {command?, title?, cols?, rows?}` → 201 `ShellInfo`
- `DELETE /api/workspace/shells?id=`
- `GET /api/workspace/preview/detect` → `Detect`
- `GET /api/workspace/preview` → `{items: PreviewInfo[]}` (state comes from a 1 s probe)
- `POST /api/workspace/preview {kind:"static"} | {kind:"port", port}` → `PreviewInfo` (idempotent)
- `DELETE /api/workspace/preview?id=`

WebSocket frames on `/api/managers/ws`, after hello and token:
- **Client to server:**
  - `shsub{id}`, `shunsub{id}`
  - `shin{id, data: b64 ≤64KiB}`: reuses `MAX_TIN_BYTES` and `inputChunks`
  - `shresize{id, cols≤500, rows≤200}`: last writer wins
  - `fsub{root}`, `funsub{root}`
- **Server to client:**
  - `sh.snapshot{id, data, cols, rows}`, `sh.data{id, data}`, `sh.exit{id, code, signal}`
  - `sh.hint{id, hint}`, `sh.list{root, items}`
  - `sherror{id, error, status}`
  - `fs{root, paths ≤200 relative, overflow?}`

Preview listener:
- `/__cm/preview.js` is the console and error hook. It sends messages to the parent with postMessage, and the parent checks `e.source` and `e.origin`.
- `/__cm/events` is an SSE stream that sends `reload`.
- Any other path is a static file served through `confine()` (folders get `index.html`) or proxied.
- Live reload: static previews always reload. Proxied previews reload only when `hmr === false`.

Lifecycle: the `shells` and `previews` singletons are stopped by `stopAll()` in the SIGINT handler (`dashboard.command.ts:107-117`). An exited shell stays listed until the owner closes it.

## Data shapes
```ts
type ShellInfo = { id: string; root: string; title: string; command: string | null; startedAt: string;
  state: "running" | "exited"; exit?: { code: number | null; signal: string | null }; ports: number[] };
type ShellHint = { kind: "port"; port: number; url: string } | { kind: "error"; text: string; file: string; line: number; col?: number }
  | { kind: "test-fail"; text: string };   // file must exist inside root (confine); identical text deduped within 30 s
type Detect = { scripts: { name: string; run: string; hmr: boolean }[]; staticEntry: string | null;
  ports: { port: number; pid: number; name: string }[] };  // scripts: dev>start>serve>preview, runner from lockfile; ports: lsof LISTEN + cwdsOf() under root
type PreviewInfo = { id: string; kind: "static" | "port"; target: number | null; port: number; state: "up" | "down"; hmr: boolean };
type PreviewMsg = { cm: "preview"; v: 1; kind: "console" | "error" | "load"; level?: "log" | "info" | "warn" | "error";
  text: string; source?: { url: string; line: number; col: number } };
type SaveState = "saved" | "unsaved" | "saving" | "conflict" | "error";
```

## Phase 1: web terminal, autosave, file events (T1, T2 and T3 run in parallel)
- **T1, server: shells, hints, watcher, hub**
  - New files: `src/server/workspace.shells.ts` (`createShellRegistry(spawn?)`), `workspace.shells.hints.ts` (pure regexes, reusing `stripAnsi` from `pty.process.ts:50`), `workspace.shells.api.ts`, `workspace.watch.ts` (`watchRoot(root, cb) => off`).
  - Edits: `managers.ws.ts` (route the shell frames and `fsub`; on close, `leaveAll`), `managers.types.ts`, `api.routes.ts` (register `shellsModule`), `workspace.api.ts` (export `rootById(db, id)`), `dashboard.command.ts` (inject `resolveRoot`, call `stopAll` on exit).
  - Tests:
    - shells: a real PTY with /bin/sh; echo; resize; exit code; DELETE ends it within 2 s; resubscribe snapshot; read-only gets 403.
    - hints: Vite, Next and bun URLs; `src/a.ts:12:3`; bun, jest and vitest failures.
    - watch: temp dir; one batch per burst; node_modules ignored; `off` closes the watcher.
- **T2, autosave, conflicts and badges (full stack)**
  - New files: `src/server/workspace.autosave.marks.ts`, `src/web/lib/workspace.autosave.ts` (hook plus a pure reducer), `src/web/lib/workspace.fs.ts` (uses `socket.fsSubscribe` from T3), `src/web/components/workspace.editor.conflict.tsx`.
  - Edits: `src/server/workspace.files.api.ts`, `workspace.editor.tsx` (status pill), `workspace.monaco.ts`, `src/web/lib/workspace.files.ts`, `workspace.tabs.tsx`, `workspace.tree.tsx`.
  - Conflict banner: Compare (Monaco `mountDiff`), Use disk version (undoable), Keep mine.
  - Badges: unsaved, saving, conflict, and "Claude" for paths in the latest turn or worker ChangeEntry (`workspace.changes.ts:58`). The badge clears when the file is opened.
  - File event while the editor is clean: re-read; if the etag differs, `replaceKeepingUndo`. While dirty: go to conflict at once.
  - Tests:
    - marks: N saves give one before mark and one after mark; without the header, one mark per save.
    - reducer: every transition; a 409 means conflict and stops autosave; a file event when clean vs dirty.
- **T3, web terminal tab**
  - New files: `src/web/lib/workspace.shells.ts`, `src/web/components/workspace.shell.tsx`. The tab strip has an activity dot, an exited state, a `:5173` port badge and "+ New". Each shell gets its own xterm via `import(XTERM_URL)` and `fitGrid`.
  - Edits:
    - `src/web/lib/managers.socket.ts`: add `shSubscribe`, `shUnsubscribe`, `shSend`, `fsSubscribe` and `fsUnsubscribe`; resend after a reconnect, the same way `terms` does.
    - `manager.session.terminal.ts`: export `themeFromTokens` and `TERM_FONT` only.
    - `src/web/lib/workspace.panel.ts`: PanelTab adds "terminal" and "preview".
    - `workspace.panel.tsx`: add the Terminal tab with markers.
  - Tests: resubscribe after a reconnect with a fake `createSocket`; reducer for activity and exit markers; `test/web.bundle.test.ts` still finds no xterm in the bundle.

## Phase 2: preview and suggestions (T4 and T5 run in parallel, after phase 1 merges)
- **T4, server preview**
  - New files: `src/server/workspace.preview.ts`, `workspace.preview.proxy.ts`, `workspace.preview.client.ts`, `workspace.preview.api.ts`, `workspace.detect.ts` (package.json, lockfile, static entry, an lsof parser using `cwdsOf` from `live.claudes.scan.ts:111`).
  - Edits: one line in `api.routes.ts`.
  - Tests:
    - static: script injected; `../` and `.git` refused; SSE reload on write.
    - proxy: gzip HTML gets injected and the encoding header dropped; `x-frame-options` stripped; WebSocket echo keeps the subprotocol; an unknown Host on a LAN bind gets 403.
    - detect: bun, pnpm and npm; `hmr` for vite and next; static entry; lsof fixture.
- **T5, web preview, suggestions and toasts**
  - New files: `src/web/components/workspace.preview.tsx` (target picker; widths Fill, 390, 768 and 1280; Reload; Open in new tab; a console and errors panel capped at 500 entries; status dot), `src/web/lib/workspace.preview.ts`, `src/web/lib/workspace.suggest.ts` (pure `suggest(inputs) → Suggestion[]`, with dismissed keys per root in sessionStorage), `src/web/components/workspace.suggest.tsx`.
  - Edits: `workspace.panel.ui.tsx` (PanelToast gets `tone` and `action`), `workspace.panel.tsx` (Preview tab and a suggestion strip), `workspace.page.tsx` (`onAsk(text)` calls `setMention({text, n})`).
  - Suggestion rules:
    - a script exists and nothing is running → "Start `bun run dev` and preview?"
    - a static entry exists → "Preview index.html?"
    - a port that hasn't been previewed yet → "Port N is listening. Preview it?"
    - an error that names a file → "Open src/x.tsx line N"
    - a test failure → "Ask Claude to fix" (last 80 lines, ≤6 KB)
    - a task exited non-zero → Restart, or Ask Claude
  - Tests: each suggestion rule; no duplicate suggestion once a port is previewed; dismissed keys stay dismissed; messages with the wrong origin or source are ignored; static and Vite `?t=` URLs map back to project files.

## Risks and rollback
- **Autosave bursts during a Claude turn** (not verified). If they cause trouble, drop the header and fall back to one mark per save every 5 s.
- **Proxy quirks:** test by hand against a real Vite app and a real Next app before merging T4.
- **Platform limits:** on Linux, recursive watch may not work, which degrades to no file events. On Windows, shells return 501.
- **Rollback:** each phase is its own merge and every change is additive, so reverting the merge commit undoes it.

## Out of scope
3-way auto-merge; preview side by side with the editor (it is a tab); shells surviving a dashboard restart; Windows PTY; Monaco language servers; LLM summaries; screenshots.
