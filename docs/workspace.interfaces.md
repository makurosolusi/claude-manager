# Workspace host interfaces (phase 1, group A)

Host verbs (socket / `hostCall`), all gated like the other manager writes. Wire fields verified on claude 2.1.335
(`test/fixtures/stream-json/real/`).

## Verbs
| Verb | Args | Result | Errors |
|---|---|---|---|
| `send` | `{ managerId, text, uuid, by?, imageIds?: string[] }` | `{ accepted: true, images?: AttachmentRef[] }` | 400 bad/too many (max 10) ids, non-image, over 5 MB, terminal manager; 404 unknown manager or upload |
| `approval.answer` | `{ approvalId, decision: "allow"\|"deny", message?, answers?, by, always?: true }` | `Approval` | 400 `always` with a deny or without `suggestions`; 409 already answered |
| `permissionMode` | `{ managerId, mode, by, confirm? }`, mode one of `default acceptEdits plan auto dontAsk bypassPermissions`; bypass needs `confirm: true` (also on the REST route) unless the chat already runs in it | `{ manager: ManagerRecord, applied: "live"\|"next-start", reason? }` | 400 other mode, 404, 409 bypass without confirm, 409 when the live Claude Code refuses the mode (e.g. bypass disabled by settings; nothing is kept). A confirmed bypass stays for that chat across restarts; a restart Claude Code starts without it falls back to `default` with a notice |

- `imageIds`: UUIDs of files the server staged at `<appDir>/workspace/uploads/<uuid>` (no extension, exact UUID as the file name).
  The host sniffs png/jpeg/gif/webp by magic bytes and sends base64 blocks before the text. A `<uuid>.name` file beside it holds
  the upload's cleaned file name. Before the turn is sent, each image is copied into `<appDir>/attachments/blobs/<sha256>` with a
  `message_attachments` row (attachments.db) keyed by the message uuid, so it outlives the 24 h staging sweep; `images` are their refs.
- Images in the chat: the `user` and `tool_result` events and the transcript API's `UiMessage.images` / `steps[].images` carry
  `AttachmentRef { key?, mime, name?, size?, missing? }` (never base64). `GET /api/attachments/<key>` serves one (a sha256, or
  `t.<session>.<offset>.<n>` read back from a transcript line); `GET /api/attachments?manager=<id>` lists a chat's stored images.
  `AttachmentRef.deleted { batch, until }` marks an image the owner deleted. `?size=thumb` on a stored image serves a preview of at
  most 256 px (webp); when it cannot be built the full image is served. An image no live chat shows is 404 `{ reason: "trashed" }`, and no thumbnail is built for it.
- Chat image storage (`storage.api.ts` reads, `storage.write.api.ts` writes; types in `attachments/storage.types.ts`; errors `{error, code?}`):
  - `GET /api/storage` → `StorageSummary`.
  - `GET /api/storage/groups?by=project|chat[&project=<key>][&cursor=][&limit=1..100]` → `Page<StorageGroup>`, largest first (default 50).
    The cursor is `<bytes>:<key>`. `project` is a by=project key, and only goes with `by=chat`.
    `root` is the project id as `GET /api/workspace/roots` shows it (masked in privacy mode).
  - `GET /api/storage/items[?chat=<session uuid>|project=<key>][&cursor=<bytes>:<sha>][&limit=]` → `Page<StorageItem>`, largest first.
    `ref.root` is the Workspace root id, so `?locate=user:<uuid>` or `tool:<id>` can open the chat at the image.
  - `GET /api/storage/clean?olderThanDays=0..3650[&scope=all|trash]` → `CleanPreview` (up to 100 items). Agents may read it.
  - `POST /api/storage/delete {items: 1..100 {uuid, idx}, dryRun?}` → `DeleteResult`; `POST /api/storage/restore {batch}` → `{restored}` (404 when the batch is gone).
  - `POST /api/storage/clean {olderThanDays, scope, confirm: true}` → `CleanResult`; 423 while another clean holds the storage lock.
  - The writes go through the dashboard write gate. A read-only dashboard or an agent caller gets 403. `If-Match` is not read.
    Bad limits, cursors, days or bodies are 400. Reads are same-origin only.
- `always: true`: the approval's `suggestions` go back to Claude as `updatedPermissions` ("Always allow in this project").
  The button says what it will remember (`setMode` -> "Allow all edits for this chat", `addRules` -> "Always allow <rule> in this project", plus any `addDirectories`); nothing else is sent.
  The audit line records `always: true` and `caps` (kinds only, e.g. `addRules:Bash`; never the rule text). An unknown approval id is a 404, with or without `always`.
  Protection matrix: a matrix "deny" is a PreToolUse hook deny and the CLI runs hooks before permission rules, so a remembered rule never un-denies it
  (tested in `test/workspace.dispatch.test.ts`). A matrix "ask" is a hook `ask`: it still prompts even when an Always rule matches.
- Image uploads: at most 3.75 MiB each (5 MiB as base64, the smallest provider limit). The page takes pictures up to 50 MB and scales a bigger one down before it goes (a GIF then becomes its first frame); staged files older than 24 h are deleted when the host starts and hourly.
- `GET /api/workspace/history?root=&before=&limit=`: all recorded sessions of the project, newest first; `{items:[{sessionId,title,lastTs}], next}`
  (`next` = the `before` of the following page, null at the end). Resuming one with no live process needs no quiet period: the host asks `claude agents`, then the process table.
- Agent "claude" = plain Claude (no `--agent`, no manager prompt); "manager" and divisions keep theirs.
- `.git` is never writable, including through a symlink in the project that points into it.
- `permissionMode`: `applied: "live"` = the running child acked within 5 s; `"next-start"` = kept, passed as `--permission-mode` at the next spawn (`reason` says why).
- `permissionMode { task: true }` (bypass only, with `confirm`; 403 for an agent on the REST route) lends bypass for one request. `ManagerRecord.permissionMode` keeps the chat's own mode; the loan is `modeTask`
  (written to disk before Claude Code is told, valid only once it took the mode). The host ends it when the request is done, cancelled or in review, on another request, on Stop, after 30 quiet minutes, after 8 h, or when anything about it is unclear, also after a restart; a child that does not confirm the way back is stopped. A message from another device is answered in the chat's own mode. `modeBack` says when and why.
- `recover { how: "next" }` (owner only on the REST route): a nearly full chat goes on in a new one, on the owner's click only (the host never does it by itself); the old chat's call name becomes `<name>-old`. The new chat gets the takeover turn; open tasks, open questions and unfiled messages move to it in one write, and back when it can't take over. 409 while the old chat works; asked again, it answers with the same new chat (`continuedIn`, `continuedFrom`).
- `GET /api/tasks/usual?project=`: the usual minutes and cost per kind of request, from at least five finished ones.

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
- `ChangeEntry {id,kind,managerId|null,turnId|null,undoOf?,label?,at(ISO, after-snapshot),state:"open"|"done"|"untracked",files,added,removed,reply?,kept?}`;
  `id` = user message uuid (turn), `task:<taskId>` (worker), uuid (manual/undo, and a turn Claude started by itself); `turnId` = the owner message of the reply it belongs to.
  `reply {files,added,removed}` = the whole reply so far, each file once with its net change; `kept {merges,commits,messages}` = what Undo leaves.
- Worktrees and nested git repos inside the project are never in a snapshot, a count or an undo.
- `ChangesList = {available:true,entries,next|null} | {available:false,reason:"git-missing",guidance}`.
- `ChangeDiff {path,status,before|null,after|null,binary,tooLarge}`; `UndoResult {undone,conflicts,entry|null}`.

## Host verbs
`cwd` = real root path, validated with `checkCwd`; home and `/` refused. `changes.list` and `changes.diff` are in `SHUTDOWN_SAFE_VERBS`.
| Verb | Args | Result | Errors |
|---|---|---|---|
| `changes.list` | `{cwd, limit?: 1-200 (50), before?: at}` | `ChangesList`, newest first | 400 |
| `changes.diff` | `{cwd, entryId, path}` | `ChangeDiff` (each text <=2 MB, else `tooLarge`) | 404 entry/path, 409 `code:"open"` |
| `changes.undo` | `{cwd, entryId, path?, force?, by}` | `UndoResult`; conflicts and no `force` -> nothing written, `entry:null` | 404, 409 `code` `open`/`untracked`/`git-missing`/`nested-repo` |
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

### Ideas in the message box
The page reads `GET /api/ideas?root=` when a box opens, on window focus, when the list is opened and after each write, never on a timer (shapes: `src/ideas/ideas.types.ts`). The box is emptied or replaced only after the write is confirmed and only if it did not change meanwhile; a 409 keeps both versions. The idea loaded in a box is remembered as `localStorage` `cm.idea.<draftKey>`, an unsaved edit as `cm.idea.edit.<id>`.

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

# Phase 4 (terminal, autosave, preview, suggestions)

Source: `PLAN/plan.workspace-phase4.md`. One change from the plan: the preview message kind `load` is `nav` (`src/web/lib/workspace.preview.ts:10`).
No new dependencies. Shells and previews are **loopback only**: a paired device gets 403.
All routes need `?root=<id from /roots>`. GETs use `checkRead`, writes use `checkWrite` (a read-only dashboard gets 403); a non-loopback caller gets 403.

## Shell routes (`workspace.shells.api.ts`)
| Route | Result | Errors |
|---|---|---|
| `GET /api/workspace/shells` | `{items: ShellInfo[]}` | 403, 501 |
| `POST /api/workspace/shells` `{command?, title?, cols?, rows?}` | 201 `ShellInfo` | 400 non-string field or cols/rows outside 1-500 / 1-200 |
| `DELETE /api/workspace/shells?id=[&end=1]` | `{closed:true}` | 404 not a shell of this project; 409 `{code:"running",command}` a command runs in it and `end=1` is missing |

- Windows answers 501 `unsupported` (no PTY).
- Without `command` the shell is `$SHELL -l` (default `/bin/zsh`); with it, a task: `$SHELL -lc <command>`. Both run in the project folder with `COLORTERM=truecolor`, 100x30 unless sized. Id is `sh-<8 hex>`.
- `ShellInfo {id, root, title (max 80), command|null, startedAt, state:"running"|"exited", exit?:{code,signal}, ports:number[]}`. An exited shell stays listed until `DELETE`. Close sends SIGHUP to the process group, then stops the PTY.
- Shells live in the dashboard process and end when it stops (the SIGINT handler awaits `stopAll()`).

## WebSocket frames on `/api/managers/ws` (after hello and token)
| Client to server | Notes |
|---|---|
| `fsub{root}` / `funsub{root}` | Watch a project (id). Needed before any `shsub` for its shells. 404 for an unknown project. |
| `shsub{id, acks?}` / `shunsub{id}` | A repeat `shsub` resends a fresh snapshot. 403 until the project's `fsub`. With `acks: true` the page reports what it has drawn (`shack`): more than 512 KiB behind it is skipped, and gets a fresh snapshot once at most 64 KiB is left. Without it the page gets everything, and a socket that falls too far behind is closed. |
| `shack{id, bytes}` | Raw bytes of the shell drawn since the last `shack` (or `shsub`). Say it once drawn, not at receipt. |
| `shin{id, data}` | base64, at most `MAX_TIN_BYTES` (64 KiB). |
| `shresize{id, cols, rows, claim?}` | 1-500 x 1-200. Counts from the view that holds the size; `claim: true` takes the hold. |

| Server to client | Notes |
|---|---|
| `sh.snapshot{id, data, cols, rows}` | On subscribe: the PTY's newest 256 KiB of output (`PTY_SCROLLBACK_BYTES`), base64. |
| `sh.data{id, data}` | Live output, base64. |
| `sh.exit{id, code, signal}` | Also sent on subscribe to an exited shell. |
| `sh.hint{id, hint}` | See below. |
| `sh.list{root, items}` | The full list of a project, sent to sockets that did `fsub` it; `root` is the project id, never a real path. |
| `sherror{id, error, status}` | 400 bad frame, 403 read-only / not loopback / no `fsub`, 404 unknown, 501 Windows. |
| `fs{root, paths, overflow?}` | Changed paths relative to the project: one batch per burst, at most 200 (`overflow: true` if more). |

Subscriptions are dropped when the socket closes (`leaveAll`).

**Hints** (`workspace.shells.hints.ts`, pure regexes, no LLM) come from the shell output, one line at a time:
- `{kind:"port", port, url}`: a `http://localhost|127.0.0.1|0.0.0.0|[::1]:<port>` URL. Adds the port to `ShellInfo.ports`.
- `{kind:"error", text, file, line, col?}`: `file:line[:col]` where `file` is an existing regular file inside the project.
- `{kind:"test-fail", text}`: a `(fail)`, `FAIL`, `✗`, `✕` or `×` line, or "N failed".
- The same text is reported once per 30 s.

**File watcher** (`workspace.watch.ts`): one recursive `fs.watch` per project, shared by all subscribers and closed with the last. Events are debounced 150 ms (a burst that never goes quiet is still sent every 1 s). `.git`, `node_modules`, `dist`, `.next`, `build` and `.turbo` are ignored. If the watch fails (for example no recursive watch on Linux) the server logs one warning and sends no file events.

## Preview routes (`workspace.preview.api.ts`)
| Route | Result | Errors |
|---|---|---|
| `GET /api/workspace/preview/detect` | `Detect {scripts:[{name,run,hmr}], staticEntry|null, ports:[{port,pid,name}]}` | |
| `GET /api/workspace/preview` | `{items: PreviewInfo[]}`; `state` is a 1 s TCP probe of the target | |
| `POST /api/workspace/preview` `{kind:"static"}` or `{kind:"port", port}` | 201 `PreviewInfo`; the same target again returns the existing one | 400 bad body, or the port is the dashboard or another preview |
| `DELETE /api/workspace/preview?id=` | `{closed:true}` | 404 |

- `PreviewInfo {id: "pv-<8 hex>", kind, target (dev-server port|null), port (the preview's own port), state:"up"|"down", hmr}`.
- Detect: `scripts` are the `dev`, `start`, `serve`, `preview` entries of `package.json`, in that order; the runner comes from the lockfile (`bun run`, `pnpm run`, `yarn`, else `npm run`). `hmr` is true for vite, next, nuxt, astro, react-scripts, webpack-dev-server, parcel, remix, svelte-kit and vinxi. `staticEntry` is the first of `index.html`, `public/index.html`, `dist/index.html`, `build/index.html`. `ports` are TCP listeners (`lsof`) whose process runs inside the project; none without `lsof` or on Windows.

## Browser tab (the Preview tab, renamed)
- The tab id stays `preview` (Alt+5); its label is "Browser". `usePanelController` adds `source` (`app` | `agent`, kept in localStorage `cm-workspace-browser-source`), `showApp()`, `showAgent()` and `max` (`src/web/lib/workspace.panel.ts`).
- The agent source opens its own dashboard feed only while the panel is open on it (`use.workspace.browser.ts`), subscribes with `bsub {mode:"stage", maxFps:10}`, and reads steps from `GET /api/browser/history/:id` plus the `bstep` frames (`use.browser.steps.ts`). A `reset` or a gap in `from` loads the list again.
- Follow picks the newest session whose `chat` is the open chat; the view then stays 5 s (`FOLLOW_HOLD_MS`). Taking control sends `bcontrol` only; `bresize` goes only with "Fit page to view" (`BrowserCanvas` `resize`).
- Pop-out opens `#/browser?session=<id>&pop=1`; there Close closes the window.

## Preview origin and security
- Each preview is its own `Bun.serve` on `127.0.0.1`, random port, so the previewed page never shares an origin with the dashboard. The iframe `sandbox` is `allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads`.
- Every request must have a Host on the preview's own loopback names (stops DNS rebinding), an `Origin` that is the preview itself or the dashboard (or none), and not `Sec-Fetch-Site: cross-site`; otherwise 403.
- **Static:** serves files of the project through `confine()` (no `..`, no escaping symlinks); `.git` is 404; GET and HEAD only; `/` shows `index.html` or redirects to the detected entry. Every HTML response gets `<script src="/__cm/preview.js">` as the first thing in `<head>`.
- **Proxy:** forwards to `127.0.0.1`, then `[::1]`. Host, Origin and Referer are rewritten to the target (so Vite `allowedHosts` and Next `allowedDevOrigins` accept it). `content-encoding`, `content-length`, `x-frame-options` and the CSP `frame-ancestors` directive are dropped from responses; redirects to localhost lose their origin. HTML is decoded, re-sent as UTF-8 and gets the script. WebSockets are piped and keep `sec-websocket-protocol`. Request bodies over 50 MiB get 413; a dead target gets 502.
- **Reserved paths:** `/__cm/preview.js` (console and error hook) and `/__cm/events` (SSE; sends `reload`).
- **Live reload:** a static preview reloads on any file change in the project. A proxied one reloads only when `hmr` is false, so a dev server with its own hot reload is left alone. `hmr` also turns true when the dev server requests a Vite, Next, webpack or Nuxt HMR path.
- **Page to dashboard:** the script sends `PreviewMsg {cm:"preview", v:1, kind:"console"|"error"|"nav", level?, text (max 4000), source?:{url,line,col}}` by `postMessage`. `nav` fires when a page starts and clears the console. The dashboard accepts a message only if `e.source` is the iframe's window and `e.origin` is the preview's origin (`parsePreviewMessage`). It keeps the last 500 lines.
- Previews end when the dashboard stops or when closed with `DELETE`.

## Autosave and conflicts
- `PUT /files/text` (phase 2) is unchanged; the page adds `X-CM-Autosave: <editId>`. With a valid id (`[A-Za-z0-9_-]{1,64}`) all saves of that burst are one Changes entry: `before` is marked on the first save, `after` 15 s after the last (`workspace.autosave.marks.ts`). Without it, each save is its own entry. Open bursts are closed when the dashboard stops (`flushAutosaveMarks`). The page starts a new edit id after 15 s of quiet.
- The page saves 800 ms after the last edit, and at once on blur, tab switch, panel close and `pagehide` (a `keepalive` request when the body is at most 64 KiB). It uses the existing `If-Match` etag.
- Save states: `saved`, `unsaved`, `saving`, `conflict`, `error` (`lib/workspace.autosave.ts`, `saveReducer`).
- Conflict: a 409 `changed-since`, or a file event with a different etag while there are unsaved edits. Autosave stops until the owner picks one of **Compare** (read-only diff, yours beside the disk version), **Use disk version** (Undo brings your text back) or **Keep mine** (overwrites the disk version).
- A file event while the editor is clean re-reads the file; a new etag replaces the text and keeps undo. A 404 on save means the file was deleted; the next save recreates it.
- Badges (`lib/workspace.badges.ts`) in the tree and tabs: **Conflict**, **Not saved**, **Saving**, **Unsaved**, **Claude** (files in the newest turn or worker Changes entry; cleared when you open the file). Worst first; a conflict hides Claude.

## Suggestions and toasts (`lib/workspace.suggest.ts`, local rules, no LLM)
Shown as a strip under the panel: at most two, each with buttons and a dismiss button. Dismissed keys are kept per project in `sessionStorage` (`cm.ws.suggest.dismissed.<root>`). A suggestion only offers; the owner clicks.
| When | Text and buttons |
|---|---|
| A task shell ended with a non-zero code or a signal | "`<cmd>` stopped with code N / was killed by SIGNAL." **Restart**, **Ask Claude** |
| A hint named a project file | "Error in `<file>`, line N." **Open `<file>` line N**, **Ask Claude to fix** |
| A test failure hint | "A test failed." **Ask Claude to fix** |
| A port is listening (from detect or a shell hint) and not previewed | "Port N is listening." **Preview it** |
| A script exists and no port listens and no task shell runs | "Start `<runner> <script>` and preview?" **Start** |
| A static entry exists and no static preview | "Preview `<entry>`?" **Preview** |
- **Start** runs the script as a task shell, waits up to 60 s for its first port, previews it and opens the Preview tab. With no port in time, or if it exits, a toast offers **Show terminal**.
- **Ask Claude** puts the text in the chat box (last 80 lines, at most 6 KB, in a code block); the owner presses send. The panel closes on narrow screens.
- Toasts (`PanelToast` has `tone` and `action`): a task that crashed (**Restart**, **Show terminal**), a preview error (**Open `<file>` line N** when the stack names a project file), and an open file that changed on disk (reloaded, or met your unsaved edits; **Open**).
