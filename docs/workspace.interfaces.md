# Workspace host interfaces (phase 1, group A)

Host verbs (socket / `hostCall`), all gated like the other manager writes. Wire fields verified on claude 2.1.335
(`test/fixtures/stream-json/real/`).

## Verbs
| Verb | Args | Result | Errors |
|---|---|---|---|
| `send` | `{ managerId, text, uuid, by?, imageIds?: string[] }` | `{ accepted: true }` | 400 bad/too many (max 10) ids, non-image, over 5 MB, terminal manager; 404 unknown manager or upload |
| `approval.answer` | `{ approvalId, decision: "allow"\|"deny", message?, answers?, by, always?: true }` | `Approval` | 400 `always` with a deny or without `suggestions`; 409 already answered |
| `permissionMode` | `{ managerId, mode, by }`, mode one of `default acceptEdits plan auto dontAsk` | `{ manager: ManagerRecord, applied: "live"\|"next-start", reason? }` | 400 other mode (`bypassPermissions` is refused), 404 |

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
