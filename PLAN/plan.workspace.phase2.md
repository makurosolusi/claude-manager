# Plan: Workspace phase 2 (Undo history, files, Monaco, right panel)

Status: approved under plan.workspace.md (owner "ya", 2026-12-03). Date: 2026-12-03.

## Manager decisions on the architect's questions
1. Host down while saving a file: save anyway (the default must never block the user); the save is recorded as untracked and the editor shows "Undo isn't available for this save because Claude's background service is off." No 503 for writes.
2. Read-only dashboard: no Files panel (403). Accepted.

## Design (architect)

**Goal:** Phase 2 Undo history (shadow git), files and changes APIs, Monaco, and the right panel, as three parallel tracks with fixed seams. **Assumptions:** Undo covers chat-mode managers only (terminal mode and worker worktrees are out); the project's own `.gitignore` applies to snapshots; read-only dashboards get no Files panel.

**Shared types (E writes in wave 0, F and G import as types only) — new file `src/host/shadow.types.ts`:**
```ts
export type ChangeKind = "turn" | "worker" | "manual" | "undo";
export interface ChangedFile { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number; binary: boolean }
export interface ChangeEntry { id: string /* turn: user msg uuid; worker: "task:<taskId>"; manual/undo: uuid */; kind: ChangeKind;
  managerId: string | null; turnId: string | null; undoOf?: string; label?: string; at: string /* ISO, after-snapshot */;
  state: "open" | "done" | "untracked"; files: ChangedFile[]; added: number; removed: number }
export type ChangesList = { available: true; entries: ChangeEntry[]; next: string | null } | { available: false; reason: "git-missing"; guidance: string };
export interface ChangeDiff { path: string; status: ChangedFile["status"]; before: string | null; after: string | null; binary: boolean; tooLarge: boolean }
export interface UndoResult { undone: string[]; conflicts: string[]; entry: ChangeEntry | null }
```
**Host verbs** (added to `HostVerbs` / `HOST_VERBS`; `changes.list` and `changes.diff` also go in `SHUTDOWN_SAFE_VERBS`). `cwd` is the real root path; it is validated with `checkCwd` (`manager.spawn.ts:160`), plus home and `/` are refused.
| Verb | Args | Result | Errors |
|---|---|---|---|
| `changes.list` | `{cwd, limit?: 1-200 (50), before?: at}` | `ChangesList`, newest first | 400 |
| `changes.diff` | `{cwd, entryId, path}` | `ChangeDiff` (each text ≤2 MB, else `tooLarge`) | 404 entry/path, 409 `code:"open"` |
| `changes.undo` | `{cwd, entryId, path?, force?, by}` | `UndoResult`; any conflicts and no `force` → nothing written, `entry:null` | 404, 409 `code` `open`/`untracked`/`git-missing` |
| `changes.mark` | `{cwd, id, phase:"before"\|"after", label?}` | `{tracked: boolean; entry?: ChangeEntry}` (`entry` on "after") | 400 |

**New event:** `UiEvent | { type: "changes"; entry: ChangeEntry }`, sent as `{type:"ev", managerId, ev}` through `subscribers.emit` when a turn or worker entry closes. It is not stored in the ring buffer; on reload the web gets it from `changes.list`.

**Storage:** `appDir()/workspace/<basename>-<sha1(realRoot)[0..12]>/` holds `shadow.git` (created with `git --git-dir=… init`, `gc.auto=0`), `index` (used as `GIT_INDEX_FILE`) and `changes.jsonl` (append-only; a later line with the same id wins). No migration; the folder can be deleted safely. A snapshot is `git add -A` then `write-tree`, giving a tree sha. Git env: `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `--work-tree=<root>`. `info/exclude` lists `node_modules/` and `.DS_Store`. Snapshots for one project are serialised through a promise chain. File stats come from `diff-tree -r --numstat -z` and are stored on the entry. Git-missing check: if `Bun.which("git")` is `/usr/bin/git` on darwin and `xcode-select -p` fails, git is treated as missing. Never call the `/usr/bin/git` shim in that case (it opens Apple's installer). Guidance text: "Undo needs Apple's Command Line Tools. In Terminal run: xcode-select --install".

**HTTP routes (F)** — all under `/api/workspace`, all take `root=<id from /roots>`, errors are `{error, code?}`. GET requests use `checkRead` (token + `sec-fetch-site` same-origin or absent; 403 in read-only mode). Writes use `checkWrite`. Every mutation runs `mark` before, then the operation, then `mark` after inside `finally`; a host-down 503 from `hostDownResponse` blocks the write.
1. `GET /files/tree?dir=&cursor=&limit=200(≤1000)` → `{dir, items:[{name,path,kind:"file"|"dir"|"blocked",size:number|null,mtime:string|null}], next}`. Folders first, then names in numeric order; `.git` is left out. "blocked" means a symlink pointing outside the root, or a special file. Errors: 400, 404.
2. `GET /files/text?path` → `{path,text,etag,size}` plus an `ETag` header (etag = sha1 of the bytes). 413 `too-large` above 2 MiB; 415 `binary` (NUL in the first 8 KB or invalid UTF-8); 404.
3. `GET /files/raw?path` → the bytes. Always sends `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'` and `Cache-Control: no-store`. png/jpeg/gif/webp (checked with `sniffImage`) go out inline with their type; everything else, SVG and HTML included, goes out as `application/octet-stream` with `attachment; filename*=UTF-8''…`.
4. `PUT /files/text?path`, `If-Match: <etag>|*`, body `{text}` (4 MB body cap, text ≤2 MiB) → `{path,etag,size,tracked}`. 409 `changed-since` with `{etag: current}`; 400 when `If-Match` is missing; 404 when the file is gone and `If-Match` isn't `*`.
5. `POST /files/ops`, body `{op:"mkdir"|"create",path,text?}` → 201. `{op:"rename",from,to}` / `{op:"delete",path,confirm?:true}` → 200 `{path,tracked}`. 409 `exists` (never overwrites); 409 `confirm` `{count}` when `confirm` is missing (the UI asks, then repeats the call); 400 for bad paths or `.git`.
6. Existing `POST /upload` (non-chat): wrapped in marks; the response gains `tracked`.
7. `GET /changes?limit&before` → `ChangesList` (when the host is down, `hostDownOk` turns this into 200 `{hostDown:true}`). `GET /changes/diff?entry&path` → `ChangeDiff`.
8. `POST /changes/undo`, body `{entryId,path?,force?}` → 200 `UndoResult`; 409 `{error:"changed since",code:"changed-since",conflicts}`; other host statuses and codes are passed through.
9. `GET /assets/monaco/<name>` (Host check only, like xterm `dashboard.api.ts:104`): names must match `^[\w-]+(\.[\w-]+)*$`, else 404. Hashed files are cached for a year; entry files get `no-cache`.

**Monaco bundling (F, copied from agent-market):** `src/server/monaco.assets.ts` builds G's entry `src/web/components/workspace.monaco.ts` (split) and `monaco-editor/editor/editor.worker.js` (not split) with `publicPath:"/assets/monaco/"`. It also adds node_modules' `LICENSE` and `ThirdPartyNotices.txt` as `LICENSE.txt` and `ThirdPartyNotices.txt`. Outputs: `workspace.monaco.js`, `workspace.monaco.css`, `editor.worker.js` and hashed chunks. In the binary it serves from `join(import.meta.dir,"monaco")`. `scripts/build.ts` `buildBinary` calls `writeMonaco("dist/.build/monaco")` first and adds `compile.assets:[that dir]`; the .app gets this through `build.native.ts:120`. Dependency: `monaco-editor ^0.58.0` (MIT, latest per https://registry.npmjs.org/monaco-editor/latest). `compile.assets` is documented at https://bun.com/reference/globals/bun/CompileBuildOptions/assets, and agent-market ships with it on bun 1.4.2.

### Steps and ownership (no file in two groups)
- **Wave 0 (E and F together, then commit):** E creates `shadow.types.ts`, adds the four verbs to `host.types.ts` and the `changes` member to `chat.events.ts`. F adds `monaco-editor` to `package.json` and `bun.lock`.
- **E, host** — new: `src/host/shadow.git.ts` (runner, init, snap, numstat, show blob, git check; the runner is injectable), `shadow.ledger.ts` (jsonl fold and paging), `shadow.track.ts` (per-manager open turn: `beforeTurn(rec,uuid)` waits up to 3 s, otherwise state "untracked" while the snapshot carries on; `onEvent` closes entries on `turn_end`, `task` started/notification and worker entries; emits `changes`), `shadow.undo.ts` (checks for conflicts by comparing `hash-object --stdin-paths` with `ls-tree` of the after snapshot; restores with `checkout <beforeTree> -- paths`; deletes added files after `confine()` from `src/server/workspace.path.ts`; brackets itself with undo-kind marks), `host.changes.verbs.ts`. Edits: `host.types.ts`, `host.dispatch.ts` (`DispatchDeps.changes?`, spread in its handlers), `host.wiring.ts` (create the tracker, call `onEvent`, pass `beforeTurn` to the registry), `manager.types.ts` (`RegistryDeps.beforeTurn?`), `manager.delivery.ts` (await it before `sendLive`, chat mode only), `chat.events.ts`.
- **F, server** — new: `src/server/workspace.files.ts` (service), `workspace.files.api.ts`, `workspace.changes.api.ts` (host caller is injectable, like `makeModeModule`), `monaco.assets.ts`. Edits: `api.routes.ts` (register modules; `read(db,url,req,session,port)`, with `hostDownOk` forwarding the extra arguments), `dashboard.api.ts` (Monaco route; pass `req`/`session` to `read`), `write.guard.ts` (`checkRead`), `workspace.api.ts` (marks around uploads), `scripts/build.ts`, `package.json`, `bun.lock`, `docs/workspace.interfaces.md` (phase-2 section).
- **G, web** — new: `src/web/components/workspace.monaco.ts` (exports `mountEditor(el,{value,path,readOnly?})→{getValue,setValue,onChange,onSave,dispose}`, `mountDiff(el,{before,after,path})→{dispose}`; Monarch language definitions only, no language workers; worker at `/assets/monaco/editor.worker.js`; follows the site theme), `workspace.panel.tsx` (Files / Editor / Changes tabs, closed by default; an aside from 1024 px, a full-screen sheet below that), `workspace.tree.tsx` (lazy tree, drop upload, new/rename/delete with the `confirm` 409, "@ Mention"), `workspace.editor.tsx` (Save and Cmd+S; on 409 offer Reload or Overwrite, which sends `If-Match:*`; image preview through a blob URL; Download; `use.dirty.guard.ts`), `workspace.changes.tsx` (list, DiffEditor, per-file Undo and Undo reply, "Undo anyway", git-missing guidance, `ChangesPill`), `src/web/lib/workspace.files.ts`, `workspace.changes.ts` (`useChanges(rootId)` listening for `changes` socket events). Client functions: `listDir(root,dir,cursor?)`, `readText(root,path)`, `saveText(root,path,text,etag|"*")`, `fileOp(root,op)`, `fetchRaw(root,path):Blob`, `listChanges(root,before?)`, `getDiff(root,entryId,path)`, `undoChange(root,{entryId,path?,force?})`. GETs send `X-CM-Token`; errors carry `status` and `code`. Edits: `workspace.frame.tsx` (panel slot and header toggle with `aria-expanded`), `workspace.page.tsx` (panel and mention state), `workspace.active.tsx`, `workspace.chat.tsx` (`footer(userUuid)` after each reply; a `running` prop instead of `chat.turn`), `workspace.composer.tsx` (`insert` prop puts `@path ` at the cursor), `workspace.new.tsx` (passes `insert` through), `workspace.attach.ts` (export `uploadFile(file,{rootId,dir},token,onProgress)`). Only `import type` from `workspace.monaco.ts`; the module itself is loaded with `import("/assets/monaco/workspace.monaco.js")` plus a CSS `<link>`. The pill reads "3 files changed +12 −4" (U+2212 minus; "1 file"; hidden at 0; "untracked" shows "Changes weren't tracked for this reply").
- **G, signed-out fix** in `workspace.active.tsx`: when `startup` is set, filter the `startup-failed` item out of HealthStrip, pass `running={working}` to `ChatThread`, and leave `blockedReason` undefined (the ProblemCard owns the message; sending a message resumes the chat).

### Tests (`bun test <files>`, plus `bun run typecheck`)
- **E:** `test/shadow.git.test.ts` (snapshot and numstat on a temp project; the user's `.git` HEAD, index and object count are unchanged; git missing means `/usr/bin/git` is never spawned, checked with a runner spy), `test/shadow.track.test.ts` (`beforeTurn` called before `child.send`; the 3 s cap produces "untracked"; worker entry; `changes` event emitted), `test/shadow.undo.test.ts` (file and reply undo; conflict without force writes nothing; force works; undoing the undo restores the file; an added file is deleted; no write through symlinks), `test/shadow.verbs.test.ts` (400/404/409 codes).
- **F:** `test/workspace.files.test.ts` (`../`, absolute paths, symlink out, `.git` writes, 2 MiB limit, binary, etag 409, `If-Match:*`, ops `exists`/`confirm`), `test/workspace.files.api.test.ts` (GET without token is 403; cross-site is 403; png inline while svg/html are attachments with nosniff and CSP; marks run in order before/after, including on failure; host down is 503), `test/workspace.changes.api.test.ts` (409 `conflicts` mapping), `test/monaco.assets.test.ts` (serving from a dir; unsafe names 404; LICENSE served). Opt-in `BUILD_BINARY_TEST=1` builds the binary and expects `GET /assets/monaco/workspace.monaco.js` to return 200.
- **G:** `test/web.workspace.files.test.ts` (URLs, token on GET, error codes), `test/web.workspace.changes.test.ts` (pill text and plurals, grouping by `turnId`, upsert on events), and a signed-out regression in `test/workspace.qa.test.ts` (no "Working…", no "Startup failed", no "stopped" line).

### QA checks
1. A Write edit, a Bash `sed` and a background worker edit each show up in Changes. The pill counts match the diff.
2. Undo a file, then Undo the reply. Edit the file, then Undo: the 409 appears, and "Undo anyway" works. Undo the undo.
3. The user's `git status`/`git log` is unchanged. A big project (node_modules with no .gitignore) doesn't block the first reply past about 3 s.
4. Path attacks return 400. SVG and HTML download rather than render. PNG previews inline. A file over 2 MB is offered as Download.
5. Edit and save; save from a second tab gets the 409 with Reload or Overwrite. Create, rename and delete (a folder delete asks to confirm). A deleted file comes back with Undo. Drag-drop upload into a folder. @-mention lands in the composer.
6. Monaco works offline in `dist/qa/claude-manager` and in the .app. The licence is reachable at `/assets/monaco/LICENSE.txt`.
7. On a Mac without the Command Line Tools: no installer pops up, and Changes shows the guidance.
8. Signed-out card shows nothing else beside it. Panel at 375 px has no horizontal scroll. Keyboard and VoiceOver work in the tree, tabs and Undo.

### Risks and rollback
- Writer lock held up to 3 s on the first snapshot.
- The shadow repo grows without bound (no gc; big binaries stored): `ponytail:` add a prune or size filter when someone hits it.
- Nested repos and submodules show up as single gitlinks only.
- Two chats in one project produce overlapping entries; the 409 check protects Undo.
- `import.meta.dir` with `splitting: true` in the binary is untested here (the opt-in test covers it).
- `host.types.ts` ends up at about 298 of 300 lines; split it next time.
- Not checked: whether `@path` expands in `-p` mode. The text mention still tells Claude which file.
- **Rollback:** remove the panel toggle and the three modules from `API_MODULES`; `beforeTurn` and `changes` are optional dependencies, so the host behaves exactly as now without them. Deleting `~/.claude-manager/workspace/*/shadow.git` is safe.

### Questions for the owner
1. Should file writes be refused (503) while the host is down, so every edit can be undone? Recommended: yes. The alternative is saving without Undo.
2. Is it OK that a read-only dashboard shows no Files panel (403), since the token is null in that mode? Recommended: yes.

Docs: F updates `docs/workspace.interfaces.md`. The README Workspace section and the CHANGELOG get written once at the end, by the manager.

Sources: [Bun CompileBuildOptions.assets](https://bun.com/reference/globals/bun/CompileBuildOptions/assets), [Bun single-file executables](https://bun.com/docs/compiler/executables), [monaco-editor latest on npm](https://registry.npmjs.org/monaco-editor/latest)