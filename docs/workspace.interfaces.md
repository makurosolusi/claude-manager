# Workspace host interfaces (phase 1, group A)

Host verbs (socket / `hostCall`), all gated like the other manager writes. Wire fields verified on claude 2.1.335
(`test/fixtures/stream-json/real/`).

## Verbs
| Verb | Args | Result | Errors |
|---|---|---|---|
| `send` | `{ managerId, text, uuid, by?, imageIds?: string[] }` | `{ accepted: true }` | 400 bad/too many (max 10) ids, non-image, over 5 MB, terminal manager; 404 unknown manager or upload |
| `approval.answer` | `{ approvalId, decision: "allow"\|"deny", message?, answers?, by, always?: true }` | `Approval` | 400 `always` with a deny or without `suggestions`; 409 already answered |
| `permissionMode` | `{ managerId, mode, by, confirm? }`, mode one of `default acceptEdits plan auto dontAsk bypassPermissions`; bypass needs `confirm: true` (also on the REST route) unless the chat already runs in it | `{ manager: ManagerRecord, applied: "live"\|"next-start", reason? }` | 400 other mode, 404, 409 bypass without confirm, 409 when the live Claude Code refuses the mode (e.g. bypass disabled by settings; nothing is kept). A confirmed bypass stays for that chat across restarts; a restart Claude Code starts without it falls back to `default` with a notice |

- `imageIds`: UUIDs of files the server staged at `<appDir>/workspace/uploads/<uuid>` (no extension, exact UUID as the file name).
  The host sniffs png/jpeg/gif/webp by magic bytes and sends base64 blocks before the text.
- `always: true`: the approval's `suggestions` go back to Claude as `updatedPermissions` ("Always allow in this project").
  The button says what it will remember (`setMode` -> "Allow all edits for this chat", `addRules` -> "Always allow <rule> in this project", plus any `addDirectories`); nothing else is sent.
  The audit line records `always: true` and `caps` (kinds only, e.g. `addRules:Bash`; never the rule text). An unknown approval id is a 404, with or without `always`.
  Protection matrix: a matrix "deny" is a PreToolUse hook deny and the CLI runs hooks before permission rules, so a remembered rule never un-denies it
  (tested in `test/workspace.dispatch.test.ts`). A matrix "ask" is a hook `ask`: it still prompts even when an Always rule matches.
- Image uploads: at most 3.75 MiB each (5 MiB as base64, the smallest provider limit); staged files older than 24 h are deleted when the host starts and hourly.
- `GET /api/workspace/history?root=&before=&limit=`: all recorded sessions of the project, newest first; `{items:[{sessionId,title,lastTs}], next}`
  (`next` = the `before` of the following page, null at the end). Resuming one with no live process needs no quiet period: the host asks `claude agents`, then the process table.
- Agent "claude" = plain Claude (no `--agent`, no manager prompt); "manager" and divisions keep theirs.
- `.git` is never writable, including through a symlink in the project that points into it.
- `permissionMode`: `applied: "live"` = the running child acked within 5 s; `"next-start"` = kept, passed as `--permission-mode` at the next spawn (`reason` says why).

## Data
- `Approval.suggestions?: Record<string, unknown>[]` (the CLI's `permission_suggestions`, e.g. `{type:"setMode",mode:"acceptEdits",destination:"session"}`,
  `{type:"addRules",rules:[{toolName,ruleContent}],behavior:"allow",destination:"localSettings"}`, `{type:"addDirectories",directories,destination}`);
  show "Always allow" only when non-empty. `Approval.always?: true` once answered that way.
- `ManagerRecord.permissionMode?` (owner pick) and `ManagerRecord.sessionId?` (the live Claude session after `/clear`; `id` stays the record key).

## Events (inside `ev`, also replayed from the ring)
- `meta` gains `slashCommands: string[]`, `skills: string[]`, `permissionMode?: string` (from `init`). A new `sessionId` in a later `meta` = `/clear` happened.
- New `{ type: "mode", permissionMode: string }`: the mode changed (the host's own switch after the ack, or the CLI's `status` line, e.g. after "Always" with a `setMode` suggestion). Repeats are dropped.
- `/clear` sent as a normal `send` text: the CLI emits `conversation_reset`, then a new `init` (new `session_id`); the host follows it and resumes that session later.

# Workspace phase 2 (Undo history, files, Monaco, right panel)

Source: `PLAN/plan.workspace.phase2.md`. Types: `src/host/shadow.types.ts`, verbs in `src/host/host.verbs.types.ts`.

**Decision 1 (manager):** a file save while the host is down still succeeds. The server's `changes.mark` calls are best-effort (never a 503 gate);
the save is recorded as untracked and the editor shows "Undo isn't available for this save because Claude's background service is off."
Decision 2: a read-only dashboard has no Files panel (403).

## Shapes (`shadow.types.ts`)
- `ChangeKind = "turn"|"worker"|"manual"|"undo"`; `ChangedFile {path,status:"added"|"modified"|"deleted",added,removed,binary}`.
- `ChangeEntry {id,kind,managerId|null,turnId|null,undoOf?,label?,at(ISO, after-snapshot),state:"open"|"done"|"untracked",files,added,removed}`;
  `id` = user message uuid (turn), `task:<taskId>` (worker), uuid (manual/undo).
- `ChangesList = {available:true,entries,next|null} | {available:false,reason:"git-missing",guidance}`.
- `ChangeDiff {path,status,before|null,after|null,binary,tooLarge}`; `UndoResult {undone,conflicts,entry|null}`.

## Host verbs
`cwd` = real root path, validated with `checkCwd`; home and `/` refused. `changes.list` and `changes.diff` are in `SHUTDOWN_SAFE_VERBS`.
| Verb | Args | Result | Errors |
|---|---|---|---|
| `changes.list` | `{cwd, limit?: 1-200 (50), before?: at}` | `ChangesList`, newest first | 400 |
| `changes.diff` | `{cwd, entryId, path}` | `ChangeDiff` (each text <=2 MB, else `tooLarge`) | 404 entry/path, 409 `code:"open"` |
| `changes.undo` | `{cwd, entryId, path?, force?, by}` | `UndoResult`; conflicts and no `force` -> nothing written, `entry:null` | 404, 409 `code` `open`/`untracked`/`git-missing` |
| `changes.mark` | `{cwd, id, phase:"before"\|"after", label?}` | `{tracked: boolean; entry?: ChangeEntry}` (`entry` on "after") | 400 |

## Event
`{ type: "changes"; entry: ChangeEntry }` inside `{type:"ev", managerId, ev}` via `subscribers.emit`, when a turn or worker entry closes.
Not stored in the ring buffer; on reload the web uses `changes.list`.

## HTTP routes (all under `/api/workspace`, `root=<id from /roots>`, errors `{error, code?}`)
GETs use `checkRead` (token + same-origin or absent `sec-fetch-site`; 403 read-only); writes use `checkWrite`. A mutation runs `mark` before, the operation, `mark` after in `finally`;
marks are best-effort (decision 1).
1. `GET /files/tree?dir=&cursor=&limit=200(<=1000)` -> `{dir, items:[{name,path,kind:"file"|"dir"|"blocked",size|null,mtime|null}], next}`; folders first, numeric name order, `.git` omitted. 400, 404.
2. `GET /files/text?path` -> `{path,text,etag,size}` + `ETag` (sha1 of bytes). 413 `too-large` over 2 MiB; 415 `binary`; 404.
3. `GET /files/raw?path` -> bytes with `nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `no-store`. png/jpeg/gif/webp inline; everything else `application/octet-stream` attachment.
4. `PUT /files/text?path`, `If-Match: <etag>|*`, body `{text}` (4 MB cap, text <=2 MiB) -> `{path,etag,size,tracked}`. 409 `changed-since` `{etag}`; 400 no `If-Match`; 404 gone unless `*`.
5. `POST /files/ops` `{op:"mkdir"|"create",path,text?}` -> 201; `{op:"rename",from,to}` / `{op:"delete",path,confirm?:true}` -> 200 `{path,tracked}`. 409 `exists`; 409 `confirm` `{count}`; 400 bad path or `.git`.
6. `POST /upload` (non-chat): wrapped in marks; the response gains `tracked`.
7. `GET /changes?limit&before` -> `ChangesList` (host down: 200 `{hostDown:true}`). `GET /changes/diff?entry&path` -> `ChangeDiff`.
8. `POST /changes/undo` `{entryId,path?,force?}` -> `UndoResult`; 409 `{error:"changed since",code:"changed-since",conflicts}`; other host statuses pass through.
9. `GET /assets/monaco/<name>` (Host check only): `^[\w-]+(\.[\w-]+)*$` else 404; hashed files cached a year, entries `no-cache`. Dependency `monaco-editor ^0.58.0` (MIT).

### Server notes (track F, as built)
- Modules: `workspace.files.api.ts` (routes 1-5), `workspace.changes.api.ts` (7-8), `monaco.assets.ts` (9); `workspace.api.ts` wraps the non-chat upload in marks. The host caller is injectable (`makeFilesModule`, `makeChangesModule`, `makeWorkspaceModule`).
- `tracked` is `true` only when both the `before` and `after` marks were tracked; a down, refusing or erroring host gives `false` and never blocks the write.
- Errors: `{error, code?}`; extra fields: 409 `changed-since` has `etag`, 409 `confirm` has `count`, 409 undo conflicts has `conflicts`. A delete always needs `confirm: true`, files included.
- `tree` cursor is the offset of the next page (an opaque string). A symlink that leaves the root, or a dangling one, is `blocked`.
- GETs of files and changes answer 403 to a caller without the token, with a cross-site `sec-fetch-site`, and in read-only mode. `read()` of an `ApiModule` now also receives `(req, session, port)`.
- Monaco: bundle built from `src/web/components/workspace.monaco.ts` (+ `editor.worker.js`, `LICENSE.txt`, `ThirdPartyNotices.txt`) on first request in dev; `scripts/build.ts` writes it to `dist/.build/monaco` and embeds it (`compile.assets`), so the binary and the .app serve it offline from `import.meta.dir/monaco`.

# Phase 3 (sign-in, Open Folder, idle pause)

Errors are `{error, code?}`; writes go through `checkWrite`. Types live in `src/claude/claude.auth.types.ts`.

## Decisions
1. `WORKSPACE_IDLE_STOP_MIN` is 10 (a fixed constant, not a setting); the prompt cache lapses after about 5 minutes, so resuming costs nothing extra.
2. No pasted login codes. If the browser shows a code, the UI says "Finish in Terminal: claude auth login". We never touch credentials.
3. Sign-in only from the computer running claude-manager; a paired phone gets "Sign in on the computer that runs claude-manager".
4. No automatic slot freeing on a new chat; the CapCard stays.
5. Out of scope (task): `POST /api/managers` accepts any absolute cwd, which then becomes a known project.

## Verified `claude auth` behaviour (Claude Code 2.1.335)
- `claude auth status` prints JSON with `authMethod` (e.g. `"claude.ai"`), `loggedIn`, `loginExpiresAt` and `email`. Never surface or log the email. Exit 0 signed in, 1 signed out.
- `claude auth login` works without a TTY. It prints "Opening browser to sign in…", "If the browser didn't open, visit:", then the URL wrapped in an OSC-8 hyperlink (`ESC]8;;<url>ESC\`), then "Paste code here if prompted >". The host is `https://claude.ai`; `--console` is expected to use `console.anthropic.com`.
- Parse the URL out of the escape; `SIGN_IN_URL_HOSTS = ["claude.ai", "console.anthropic.com"]`, any other host is dropped.

## Shapes
```ts
type AuthState = "signed-in" | "signed-out" | "connection" | "missing" | "unknown";
type LoginState = "idle" | "waiting" | "done" | "failed" | "cancelled";
interface AuthView { state: AuthState; method: string | null; checkedAt: string;
  login: { state: LoginState; url: string | null; reason?: "timeout" | "exited" } }
```
`ManagerRecord.workspace?: true` marks a Workspace chat. Host verbs `start` and `continue` take `workspace?: boolean`.
`WorkspaceRoot.openedAt?: string` is set for folders added with Open Folder.

## HTTP routes
| Route | Result | Notes |
|---|---|---|
| `GET /api/claude/auth` | 200 `AuthView` | Custom connection -> `connection` with no spawn; ENOENT -> `missing`; exit 0 `signed-in` (`method` from `authMethod`), exit 1 `signed-out`, else `unknown`. Cached 30 s, timeout 10 s, env `withConnection(process.env)`, binary `CLAUDE_MANAGER_CLAUDE_BIN \|\| DEFAULT_CLAUDE_BIN`. |
| `POST /api/claude/auth/login` `{}` | 202 `AuthView` | A second call while waiting joins it. 403 `local-only` unless Origin is loopback (`LOCAL_HOSTS`); 409 `connection` in custom mode; 409 `claude-missing`. Child spawned detached, stdin piped and never written, killed after `LOGIN_TIMEOUT_MS = 600_000`. Child stdout is never logged or returned. Exit 0 -> refresh status -> `done`. |
| `POST /api/claude/auth/login/cancel` | 200 `AuthView` | Kills the process group; idempotent. |
| `GET /api/workspace/roots` | items gain `openedAt?` | |
| `POST /api/managers`, `POST /api/managers/continue` | body gains `workspace?: boolean` | 400 if not a boolean. |

## Host
No new verbs. `start` and `continue` pass `workspace` into `newRecord`. `reapTick` uses `(rec.workspace ? WORKSPACE_IDLE_STOP_MIN : HOST_IDLE_SUSPEND_MIN) * MINUTE_MS`.
`isQuiet` is unchanged: a pending approval, a running turn or a busy worker is never stopped. Exit reason stays `reaped`, status `suspended`.

## CLI
The `projects` command gains a subcommand `add` (path, optional `--json`): real path, must be a directory, not `/`, not HOME (`rootProblem()` in `workspace.path.ts`, shared with `resolveRoot`).
Upserts `appDir()/workspace/folders.json` `{version:1, folders:[{path, openedAt}]}` (newest first, max 50); prints `{"ok":true,"path":…,"openedAt":…}`.

## Native bridge (app only; the web build hides the item)
- Handler `cmWorkspace` (`WKScriptMessageHandlerWithReply`, content world `.page`).
- Page sends `{type:"openFolder"}`. Reply `{ok:true, openedAt}` or `{ok:false, reason:"cancelled"|"refused"|"failed", message?}`.
- Any other message or field is ignored. Accepted only from the main frame with an origin on `localHosts` and the dashboard's port. One panel at a time.
- File > Open Folder… (⌘O) runs the same flow, then loads `#/workspace?opened=<openedAt>`.

## Web client functions
- `lib/claude.auth.ts`: `getAuth()`, `startLogin()`, `cancelLogin()`, `useAuth()` (polls every `LOGIN_POLL_MS = 2000` while waiting), pure `signInStep(view, err?)`.
- `lib/native.bridge.ts`: `hasNativeBridge()`, `openFolder(): Promise<OpenFolderReply>` (never throws), `rootForOpened(roots, openedAt)`.
- `continueSession(…, workspace?)` and `startChat` send `workspace: true`.

## Sign-in copy
Card "Sign in to Claude": "Claude needs your Claude account before it can answer. You sign in in your browser; nothing is typed here." [Sign in] [Try again].
Waiting: "Finish signing in in your browser. This updates by itself." + "Browser didn't open? Open the sign-in page." + Cancel. Done: close and run `onRetry`.
Failed: "Sign-in didn't finish" (timeout: "took too long") + Try again + the Terminal fallback. Local-only: "Sign in on the computer that runs claude-manager."
Custom connection: "Your custom connection was refused. Check it on the Claude page" (link `#/claude`).

# Open folder… and New project… in the browser

Routes in `src/server/workspace.open.api.ts` (service `workspace.folders.ts`, name rules `workspace.name.ts`, shared with the page).
All three need the token (`checkRead`/`checkWrite`, so 403 in a read-only dashboard) and a loopback page: a paired phone gets 403 `local-only`. While privacy mode is on all three answer 403 `privacy` ("Turn off privacy mode to open or create folders") and carry no path.
Paths may start with `~` (expanded on the server); anything else must be absolute. Errors are `{error, code?}`.

| Route | Result | Errors |
|---|---|---|
| `GET /api/workspace/browse?path=&hidden=1` | `{path, parent\|null, home, entries:[{name,path,hidden,git}], truncated, places:[{name,path}], recent:[{name,path}]}` | 400 relative path or a file, 403 `denied` (unreadable), 404 `not-found` |
| `POST /api/workspace/open {path}` | `{path, openedAt}` | 400 `refused` (`rootProblem`), 404 |
| `POST /api/workspace/create {parent, name, git?}` | 201 `{path, openedAt, git:"initialized"\|"skipped"\|"missing"\|"failed", note?}` | 400 `bad-name` / `refused`, 403 `denied`, 404 parent, 409 `exists` |

- Browse lists sub-folders only (never files), symlinks resolved to their real path, dot-folders only with `hidden=1`, sorted by name (numeric), at most `MAX_FOLDER_ENTRIES = 2000` (`truncated: true` only when a real folder was left out; dangling links and links to files never count). The contents of a credential dot-dir of home (`SENSITIVE_HOME_DIRS`) and of anything inside a system root (except `/tmp` and `/var/folders`) are refused with 403 `blocked`; the folder itself is still listed. `path` defaults to HOME. Places: Home, then Desktop, Documents, Developer, Projects, code when they exist; `recent` = the newest 8 opened folders.
- Open: real path, `rootProblem()`, then `addOpenedFolder()`. `openedAt` is the same contract as the native bridge: `#/workspace?opened=<openedAt>` + `rootForOpened` selects it.
- Create: name not empty, at most 100 characters and 255 UTF-8 bytes, no `\p{Cf}` (bidi, zero-width), no `/` `\`, no `..`, no leading dot, no control characters, no leading or trailing space. The parent is HOME or a folder `rootProblem` accepts, never inside a system root (temp folders excepted) or `~/Library`; a path too long for the disk is 400; `mkdir` is not recursive and an existing name is 409. `git init` runs only when `findGit()` finds a usable git (on macOS `/usr/bin/git` only with the Command Line Tools), with `GIT_*` dropped and `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`; otherwise `git: "missing"` with a `note`, and the folder is still created and opened.
- Web (`lib/workspace.folders.ts`, `components/workspace.folder.{browser,dialogs}.tsx`): the project picker and the no-projects state offer Open folder… and New project… (hidden in a read-only dashboard); ⌘O opens the Open folder dialog in a browser. In the macOS app Open folder… stays the native panel; New project… is the web dialog in both. Success goes to `?opened=`, which selects the project and shows a new chat. New project… remembers its last location (`localStorage` `cm-workspace-new-parent`, default `~/Documents`).
