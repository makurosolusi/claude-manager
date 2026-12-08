# Plan: Workspace phase 3 (sign-in, Open Folder, idle pause)

Status: approved (owner "ya", 2026-12-03). Date: 2026-12-03.

## Manager decisions (architect's questions)
1. `workspaceIdleStopMin` default 10 (prompt cache expires after ~5 min, so resuming costs nothing extra); configurable.
2. No pasted login codes; if the browser shows a code, show "Finish in Terminal: claude auth login" as the fallback. We never touch credentials.
3. Sign-in only from the computer running claude-manager (paired phones get a plain "Sign in on the computer that runs claude-manager").
4. No automatic slot freeing on a new chat in phase 3; the CapCard stays.
5. Out of scope, recorded as a task: `POST /api/managers` accepts any absolute cwd (that folder then becomes a known project).

## Design (architect)

**Owner decisions (recommendation first)**
1. `workspaceIdleStopMin` default: **10**. Claude's prompt cache expires after about 5 minutes anyway, so resuming after 10 costs nothing extra.
2. When the browser shows a login code instead of redirecting back: **don't accept pasted codes**. Show "Finish in Terminal: claude auth login" instead, so we never touch credentials.
3. Sign-in from a paired phone: **refuse** (sign-in only from the computer running claude-manager, `local-only`). The browser and the localhost callback live on the Mac.
4. Free a slot automatically when a new chat hits the cap: **not in phase 3**. The CapCard stays.

**Step 0 (manager, in parallel with wave 0)**, using a throwaway `CLAUDE_CONFIG_DIR=$(mktemp -d)`; never print raw status output (it contains the email):
- `claude auth --help`
- `claude auth status; echo $?` piped through jq to keep only `authMethod` and `loginExpiresAt`
- `claude auth login </dev/null | cat`: does it print a URL (which host), open the browser, exit 0 after sign-in, and what happens on cancel?

If `login` needs a TTY, the fallback is to run it under `script -q /dev/null` (no new dependency).

**Wave 0 contract (one worker, then commit)**
- `src/host/host.types.ts`: `ManagerRecord.workspace?: true` (a Workspace chat). `start` and `continue` args gain `workspace?: boolean`. File goes from 288 to about 291 of 300 lines.
- `src/config/config.managers.ts`: `workspaceIdleStopMin: 10`, range `[1, 1440]`.
- `src/control/config.settings.ts`: row "Minutes a quiet Workspace chat runs before it pauses; the next message resumes it", applies on host restart.
- New `src/claude/claude.auth.types.ts`:
  ```ts
  export type AuthState = "signed-in" | "signed-out" | "connection" | "missing" | "unknown";
  export type LoginState = "idle" | "waiting" | "done" | "failed" | "cancelled";
  export interface AuthView { state: AuthState; method: string | null; checkedAt: string;
    login: { state: LoginState; url: string | null; reason?: "timeout" | "exited" } }
  ```
- `src/web/lib/workspace.client.ts`: `WorkspaceRoot.openedAt?: string`.
- `docs/workspace.interfaces.md`: phase-3 section (everything below).
- `docs/configuration.md`: the new key.

**HTTP routes.** Errors are `{error, code?}`. Writes go through `checkWrite`.
- `GET /api/claude/auth` → 200 `AuthView`.
  - Custom connection → `state: "connection"` with no spawn.
  - `ENOENT` → `missing`.
  - Exit 0 → `signed-in` with `method` from `authMethod`; exit 1 → `signed-out`; anything else → `unknown`.
  - Cached 30 s; timeout 10 s; env is `withConnection(process.env)`; binary is `CLAUDE_MANAGER_CLAUDE_BIN || DEFAULT_CLAUDE_BIN`.
- `POST /api/claude/auth/login` `{}` → 202 `AuthView`. A second call while one is waiting joins it.
  - 403 `local-only` when Origin isn't a loopback origin (`LOCAL_HOSTS`).
  - 409 `connection` in custom mode; 409 `claude-missing` when the binary isn't found.
  - Child is spawned detached with stdin piped but never written; killed after `LOGIN_TIMEOUT_MS = 600_000`.
  - `url` is only a URL whose host is on `SIGN_IN_URL_HOSTS` (filled from Step 0).
  - Child stdout is never logged or returned. Exit 0 → refresh status → `done`.
- `POST /api/claude/auth/login/cancel` → 200 `AuthView` (kills the process group; idempotent).
- `GET /api/workspace/roots`: items gain `openedAt?`.
- `POST /api/managers` and `POST /api/managers/continue`: body gains `workspace?: boolean` (400 if not a boolean).

**Host:** no new verbs. `start` and `continue` pass `workspace` into `newRecord`. `reapTick` uses `(rec.workspace ? workspaceIdleStopMin : hostIdleSuspendMin) * MINUTE_MS`. `isQuiet` is unchanged, so a chat with a pending approval, a running turn or busy workers is never stopped. Exit reason stays `reaped`, status `suspended`.

**CLI:** `claude-manager projects add <path> [--json]` resolves the real path and requires a directory that is not `/` and not HOME (a shared `rootProblem()` in `workspace.path.ts`, also used by `resolveRoot`). It upserts `appDir()/workspace/folders.json` `{version:1, folders:[{path, openedAt}]}` (newest first, capped at 50) and prints `{"ok":true,"path":…,"openedAt":…}`, with errors via `jsonErrors`.

**Bridge (app only; the web build hides the item):**
- Handler `cmWorkspace` (`WKScriptMessageHandlerWithReply`, content world `.page`).
- Page sends `{type:"openFolder"}`. Reply is `{ok:true, openedAt}` or `{ok:false, reason:"cancelled"|"refused"|"failed", message?}`.
- Any other message or field is ignored.
- Accepted only from the main frame with an origin on `localHosts` and the dashboard's port. One panel at a time.
- The app's menu item File > Open Folder… (⌘O) runs the same flow, then loads `#/workspace?opened=<openedAt>`.

**Web client functions**
- `lib/claude.auth.ts`: `getAuth()`, `startLogin()`, `cancelLogin()`, `useAuth()` (polls every `LOGIN_POLL_MS = 2000` while waiting), and pure `signInStep(view, err?)`.
- `lib/native.bridge.ts`: `hasNativeBridge()`, `openFolder(): Promise<OpenFolderReply>` (never throws), `rootForOpened(roots, openedAt)`.
- `continueSession(…, workspace?)` and `startChat` send `workspace: true`.

**Sign-in copy**
- Card: "Sign in to Claude". Body: "Claude needs your Claude account before it can answer. You sign in in your browser; nothing is typed here." Buttons: [Sign in] [Try again].
- Waiting: "Finish signing in in your browser. This updates by itself." Link: "Browser didn't open? Open the sign-in page." Button: Cancel.
- Done: closes the sheet and runs `onRetry`.
- Failed: "Sign-in didn't finish" (timeout: "took too long") + Try again + the Terminal fallback.
- Local-only: "Sign in on the computer that runs claude-manager."
- Custom connection: "Your custom connection was refused. Check it on the Claude page" (link to `#/claude`).

**Tracks (no file in two tracks)**
- **A, sign-in.** New: `src/claude/claude.auth.ts` (status), `src/claude/claude.auth.login.ts` (the login process, with an injectable spawn), `src/server/claude.auth.api.ts`, `src/web/lib/claude.auth.ts`, `src/web/components/workspace.signin.tsx` (native `<dialog>` built like `confirm.dialog.tsx` with `focusInitial`). Edits: `src/server/api.routes.ts`, `src/control/ops.catalog.ts` (two EXEMPT rows, "owner's own consent in their browser"), `workspace.states.tsx` (ProblemCard signed-out gets Sign in plus the connection variant), `workspace.new.tsx` (shows the card ahead of time when `signed-out`, so the first message isn't lost).
- **B, folders (TypeScript side).** New: `src/claude/projects.opened.ts`. Edits:
  - `claude.projects.ts`: merge opened folders outside the 5 s cache.
  - `workspace.api.ts`: `openedAt` in roots.
  - `workspace.path.ts`: `rootProblem`.
  - `projects.command.ts`: the `add` subcommand.
  - `workspace.rail.tsx`: "Open Folder…" in the project popover when the bridge exists, plus a "· paused" label for `suspended` rows.
  - `workspace.page.tsx`: `opened` parameter → `location.replace(workspaceHref(id))`, and the in-app empty state gets an Open Folder button.
  - New: `src/web/lib/native.bridge.ts`.
- **C, native.** New: `native/macos/WorkspaceBridge.swift` (handler, folder panel, `CLI.run(["projects","add",path,"--json"])` off the main thread, the `runOpenPanel` helper using `params.allowsMultipleSelection` and `allowsDirectories`). Edits:
  - `AppDelegate.swift`: register the handler, add the `runOpenPanel` delegate method, the File menu ⌘O, and cancel non-http(s)/about navigations.
  - `scripts/build.native.ts`: add it to `APP_SOURCES`.
  - `docs/native.md`.
- **D, idle stop.** Edits:
  - Host: `src/host/manager.registry.ts` (278 to about 285 of 300 lines), `manager.spawn.ts` (`newRecord`), `host.dispatch.ts` (`start` and `continue` arguments).
  - Server: `src/server/managers.api.ts`.
  - Web libs: `src/web/lib/managers.client.ts`, `continue.session.ts` (Target `workspace?`), `workspace.use.ts` (`asPast` sets `workspace: true`, so the rail is untouched), `workspace.send.ts` (keep the attachments and add `retry(key)`).
  - Web components: `workspace.active.tsx`. In a reaped, suspended chat it shows the strip "Paused to free up room. Send a message and Claude picks up where you left off.", which changes to "Picking up where you left off…" while sending. A send that fails with `parseCap` shows CapCard with a resend.

**Tests** (`bun test <files>` plus `bun run typecheck`)
- **A**
  - `test/claude.auth.test.ts`:
    - status: exit 0, exit 1, ENOENT, and custom mode (no spawn, checked with a spy).
    - login: a URL host not on the allowlist is dropped; no email from fixture stdout ends up in the view.
    - lifecycle: waiting → done, failed, timeout kills the process group, cancel.
  - `test/claude.auth.api.test.ts`: cross-site 403, a non-loopback allowed origin gets 403 `local-only`, 409 `connection`, a second POST gets 202 again (joins), cancel.
  - `test/web.claude.auth.test.ts`: `signInStep` and the request URLs.
- **B**
  - `test/projects.opened.test.ts`:
    - refusals: `/`, HOME, a file, a missing path.
    - storage: dedupe, cap.
    - visibility: the folder is in roots at once with `openedAt`.
  - extend `test/projects.command.test.ts`: `add --json`.
  - `test/web.native.bridge.test.ts`: without webkit → no item and a `failed` reply; reply mapping; `rootForOpened`.
- **C:** extend `test/build.native.test.ts` (`APP_SOURCES` includes the bridge file); `bun run build:native` compiles.
- **D**
  - `test/workspace.idle.test.ts`:
    - only the flagged record pauses after the short window.
    - pending approval, an open turn and a busy worker each prevent the pause.
    - a send after the pause resumes the same session and delivers the turn.
    - the `start` and `continue` flags persist.
    - terminal managers are unchanged.
  - Web: `pausedNote` and cap retry helpers.

**QA**
1. With a temp `CLAUDE_CONFIG_DIR` on the QA dashboard: the sign-in card shows before sending, the browser flow finishes, the chat retries. Cancel and the 10-minute timeout behave.
2. Custom connection mode: the sheet never shows. A phone origin is refused.
3. In the app, ⌘O and the rail item: the folder appears and is selected. HOME is refused. Cancel does nothing. The browser build has no item and no console errors.
4. The paperclip opens the native panel (multiple files, no folders). A PNG dropped from Finder becomes a chip. A drop on another page doesn't navigate away.
5. From Web Inspector, `postMessage({type:"openFolder",path:"/etc"})` ignores the path; `{type:"readFile"}` is refused.
6. With `workspaceIdleStopMin=1`, a quiet chat pauses within about 2 minutes (the reaper runs every 60 s). A Managers-page chat stays running. An approval, a long turn or a worker blocks the pause. A send resumes with context intact. Four busy chats give CapCard. A tab open on a chat when it pauses keeps its messages.

**Risks and rollback**
- `login` without a TTY is unverified (Step 0 decides; fallback via `script`).
- The paste-code path isn't supported (Terminal guidance instead).
- An unanswered message after startup-failed is lost (lowered by the up-front card).
- Chat records created before phase 3 keep the 30-minute window.
- `host.types.ts` and `manager.registry.ts` are over 80% of their line limits.
- Rollback:
  - Remove the auth module from `API_MODULES`.
  - Drop the rail and empty-state items.
  - Unset the config key.
  - `folders.json` is safe to delete.
  - Reinstall the previous .app.

Docs: the README and CHANGELOG are written once at the end by the manager, after 3.7.0 ships.

Sources: [CLI reference](https://code.claude.com/docs/en/cli-reference), [Authentication](https://code.claude.com/docs/en/authentication), [WKUIDelegate](https://developer.apple.com/documentation/webkit/wkuidelegate.md), [WKOpenPanelParameters](https://developer.apple.com/documentation/webkit/wkopenpanelparameters.md), [WebKit bug 137759](https://bugs.webkit.org/show_bug.cgi?id=137759)