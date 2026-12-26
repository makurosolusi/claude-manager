# Fast dashboard (#557, T-1361)

**Goal:** a page switch shows content at once; reload or restart < 0.5 s; first open after an update < 1 s (80 ms, 20 Mbit/s). Look and buttons stay unchanged.

**Assumptions:** the timings are the manager's measurements. Source runs and the compiled binary must both work.

## Recommendation
Put one shared store under the unchanged `useApi`, save an allow-listed part of it in IndexedDB, and send every request through one small queue. Serve the app as its own split, precompressed bundle, as Monaco and the notes editor already are. Announce changes on the existing managers WebSocket. No new dependency, no service worker.

## Decisions

**D1 Store.** Today data lives in component state (`src/web/lib/api.client.ts:98,127`), so leaving a page discards it.
- Module Map keyed by `identityOf(url)`, read with `useSyncExternalStore`. `keepRef`, `stale` and error semantics stay.
- Join an in-flight read only if the full URL is equal and it started after the last write. Answers apply by sequence, so an older one never wins.
- Mount: show held data; revalidate if older than 2 s. A tick or retry always reads.
- Abort one tick after the last listener leaves.
- Bound: 200 entries / 24 MB, LRU among entries without listeners; no time limit.
- Any successful write marks all unmounted entries stale.
- **Never shown from an earlier visit** (skeleton until fresh): `/api/approvals*`, `/api/needs`, `/api/policy*`, `/api/privacy`, `/api/session`, devices, shells, browser state, Claude auth and connections. The per-tab copy that fills a page after a reload (docs/plans/chat-keeps.md, 2A) leaves these out too.

**D2 Last view.** IndexedDB, not localStorage: localStorage is small and already holds prefs such as `cm-workspace-sidebar`.
- Database `cm-view`: 4 MB total, 512 KB per entry, 24 h on every device.
- A reader that is not on this computer (a paired device, or anything but loopback on the dashboard's own port, such as an ssh tunnel on another port) keeps no chat list. A tunnel on the same port cannot be told from this computer, so no chat name, title or label is kept anywhere, nor the name the owner calls a manager by (a row shows its usual nickname until it is read).
- The server puts a boot tag into `/`, which is served only after the gate and `no-cache` (`src/server/app.shell.ts:34-42`): version, schema, viewer key, privacy flag. Never the token. Any mismatch drops the stored data.
- Viewer key = hash of host name, home folder and device id (or "local"), because one localhost port can be a tunnel to another machine.
- Privacy on: clear, show nothing, store nothing.
- There is no sign-out feature. The equivalents clear the store: `revoked`/4403, the device gate, the pair/removed page.
- **Allow-list (exact paths):** `/api/divisions`, `/api/projects`, `/api/workspace/roots`, `/api/workspace/sidebar`, `/api/managers` (without error text), `/api/agents`, `/api/agent-use`, `/api/tiers`, `/api/roles`, `/api/overview`, `/api/usage/teams`, `/api/sessions/summary`, `/api/market/installed`, `/api/whatsnew`.
- **Everything else is denied**, including session/tokens, transcripts, history, approvals, policy, people chat, peers, telegram, recordings, notes, memory, files, shells, browser, devices, speech, config, search, jobs.
- Acting on an old view: restored entries carry `restored: true` and show a small "updating" mark. Both write funnels wait until restored entries on screen are refreshed or failed, at most 3 s. After that the server decides (If-Match, 404, 409).

**D3 Queue.** `src/web/main.tsx:9` already wraps `window.fetch`, so one place covers `useApi`, `getJson`, `call` and about 30 raw `fetch` sites.
- At most 5 GETs at once, at most 2 of them low priority. One of the six HTTP/1.1 connections stays free for writes.
- Writes, keepalive requests, streams, `/api/session`, `/api/meta` and anything outside `/api/` bypass the queue.
- Long-lived: one WebSocket per page (outside the six). On demand: `/api/remotes/events`, the browser video stream, the live speech socket.

**D4 Bundle.** The binary build already sets `splitting: true` (`scripts/build.ts:64`), but pages are static imports (`src/web/app.routes.tsx`), so there is nothing to split.
- Separate `Bun.build` of `src/web/index.html`, embedded through `compile.assets`, like `src/server/notes.editor.assets.ts`.
- `.br` and `.gz` are made at build time. Both are needed: browsers offer br only on secure origins, and plain-http LAN gets gzip.
- Hashed files are `immutable`; `/` stays `no-cache`.
- I found no built-in HTTP response compression in Bun's bundled docs, only WebSocket `perMessageDeflate`.
- Already separate: Monaco, xterm, TipTap, the voice detector. Known heavy part in the entry: `recharts` (`components/ui/chart.tsx:5`, `components/cost.chart.tsx:1`). Other module sizes can't be derived by reading; F0 lists them.

**D5 Announcements.** Reuse `/api/managers/ws`. New frame with per-topic versions; the same versions in `/api/meta` as fallback. When the socket drops, today's 5 s poll takes over. It is the existing socket, so tunnels need nothing new.

**D6 Cut.** Service worker, HTTP/2, a query library, a single "snapshot" endpoint, storing transcripts, merging all ~30 pollers.

## Tasks

### F0 Prove the bundle (no product change)
Files: `test/app.assets.proof.test.ts` (new; F7 replaces it).
- (a) HTML entry + `splitting` + `publicPath` + tailwind gives hashed chunks, absolute URLs and one stylesheet.
- (b) A tiny compiled binary reads an embedded folder holding `.br` and `.gz`.
- (c) A Response with our own `content-encoding` arrives unchanged.
- (d) `metafile: true` prints the 30 largest modules.

Test: `bun test test/app.assets.proof.test.ts`. If (a) fails: use `src/web/main.tsx` as entry and write the HTML ourselves.

Result (25 Dec, macOS, Bun 1.4.2, not the pinned 1.4.5): (a)-(d) hold. The script is one 4.5 MB chunk (gzip 1.47 MB, br 1.11 MB) until F8 splits the pages; CSS is 277 KB (gzip 39 KB); `minChunkSize: 16384` changes nothing yet. Largest scripts: react-dom 208 KB, tailwind-merge 30 KB, `settings.registry.ts` 23 KB.

### F1 Shared store (installable alone)
Files: `src/web/lib/api.store.ts` (new), `src/web/lib/api.client.ts`, `test/api.store.test.ts` (new).
```ts
interface Entry { url: string; path: string; data?: unknown; error?: Error; okAt?: number; restored?: boolean }
read(url: string, o: { force: boolean }): void
subscribe(key: string, cb: () => void): () => void
peek(key: string): Entry | undefined
noteWrite(): void
seed(entries: Entry[]): void
whenFresh(maxMs: number): Promise<void>
```
`useApi` and `useApiMany` keep their signatures.
- Tests: two readers = one request; A→B→A shows data in the first render; old answer after new is dropped; abort after the last listener; eviction; never-old paths start empty. Also `test/web.api.client.test.ts`.
- Risk: a page relied on an empty start. Undo: revert; no stored state.

### F2 One session request and write funnels (after F1, installable)
Files: `src/web/lib/api.write.ts`, `src/web/lib/agent.write.ts`, `src/web/lib/managers.client.ts`, `test/api.write.join.test.ts` (new).
- `loadSession()` (`api.write.ts:27`) joins an in-flight call; `agent.write.ts:54` uses the cached `getSession()`.
- `sendJson` (`api.write.ts:49`) and `once()` for non-GET (`managers.client.ts:45`) await `whenFresh(3000)`, then call `noteWrite()` on success.
- Tests: five mounts = one session request; token 403 still retries once; a write waits for a restored entry and goes out after 3 s.
- Risk: a write waits up to 3 s on a dead line. Undo: revert.

### F3 Workspace starts filled (after F1, installable)
Files: `src/web/lib/workspace.use.ts`, `src/web/lib/managers.list.store.ts`, `src/web/lib/workspace.sidebar.use.ts`, `test/workspace.warm.test.ts` (new).
- `useRoots` and `useRecents` read through the store. Manager rows survive the last listener. `useSidebarDoc` (`workspace.sidebar.use.ts:38`) and `useProjectFacts` (`:58`) seed from the last value.
- The sidebar etag logic is unchanged: a seeded doc can't be edited until `load()` returns.
- Tests: second mount renders rows without waiting; edit before load is not sent. Risk: a removed project shows briefly. Undo: revert.

### F4 Boot tag and clearing (parallel with F1, installable)
Files: `src/server/app.shell.ts`, `src/server/view.boot.ts` (new), `src/server/gate.pages.ts`, `test/app.shell.test.ts`.
```ts
interface ViewBoot { v: string; schema: number; viewer: string; paired: boolean; privacy: boolean }
bootTag(b: ViewBoot): string // JSON script tag, "<" escaped
```
- The tag is made per request and never cached with the shell. Pair/removed pages run `indexedDB.deleteDatabase("cm-view")`.
- Tests: tag only after the gate; no token in the page; two devices get different keys; privacy flag follows the switch. Undo: revert.

### F5 Last view (after F1, F2, F4)
Files: `src/web/lib/view.store.ts` (new), `src/web/lib/view.allow.ts` (new), `src/web/main.tsx`, `src/web/app.tsx`, `src/web/lib/device.gate.ts`, `src/web/components/privacy.control.tsx`, `src/server/webapp.ts`, `src/web/lib/install.app.ts`, `test/view.store.test.ts` (new).
```ts
mayKeep(path: string): boolean
restoreView(boot: ViewBoot, maxMs: number): Promise<Entry[]>
keepView(e: Entry): void // debounced
clearView(): Promise<void>
```
- `main.tsx` restores for at most 100 ms, seeds, then renders. `app.tsx` shows the mark and clears on `revoked`.
- `privacy.control.tsx:28` clears after switching on.
- The comments saying nothing is kept on the device (`webapp.ts:5-6`, `install.app.ts:11`) change here.
- Tests (injected storage): each denied family refused; mismatch drops all; caps and age; blocked IndexedDB still renders.
- Risk: data at rest. Undo: revert and ship `deleteDatabase("cm-view")` once.

### F6 Queue (after F5, installable)
Files: `src/web/lib/net.queue.ts` (new), `src/web/main.tsx`, `test/net.queue.test.ts` (new).
```ts
createQueue(send: typeof fetch, o: { max: 5; maxLow: 2 }): typeof fetch
priorityOf(url: string): "high" | "low"
```
- Low: whatsnew, feedback, update, companion, usage. A slot frees when headers arrive for streams, when the body ends otherwise.
- Tests: order, limits, abort removes a queued item, a failure frees its slot, writes and streams bypass.
- Risk: a leaked slot stalls the page, so a slot is released after 30 s at the latest. Undo: remove one line in `main.tsx`.

### F7 Own compressed bundle (after F0, F4; installable)
Files: `src/server/app.assets.ts` (new), `src/server/app.shell.ts`, `src/commands/dashboard.command.ts`, `scripts/build.ts`, `test/app.assets.test.ts` (new), `test/app.shell.test.ts`, `test/binary.smoke.test.ts`; delete `test/app.assets.proof.test.ts`.
```ts
APP_PREFIX = "/assets/app/"; APP_EMBED_DIR = "app-shell"
buildApp(): Promise<Map<string, Blob>>
appPage(): Promise<string>
serveApp(req: Request): Promise<Response>
appShell(page: () => Promise<string>, access: Access): Record<string, ShellRoute>
```
- Options: `splitting`, `minify`, `minChunkSize: 16384`, production define, and `root` = the checkout (Tailwind scans `root`, else the current folder). Import the tailwind plugin dynamically, only from source.
- `writeApp(dir)` beside `writeNotesEditor` in `scripts/build.ts`, added to `assets`. It writes `index.html` plain and every other file as `.br` and `.gz` only; a client that takes neither gets the `.gz` unpacked. The HTML import and the shell's read of its own page are gone, and the CLI build no longer needs the plugin.
- `appShell` adds the public `/assets/app/*` route. br if offered, else gzip, else plain; `Vary: Accept-Encoding`; an ETag per encoding. From source: built once per process, each encoding on first request (brotli at quality 5).
- No hot reload: the dashboard already served with `development: false`. A source change needs a restart, as before.
- Tests: encodings, 404 for unknown names, immutable only on hashed files, page still gated, `bun test test/binary.smoke.test.ts`.
- Risk: a file missing from the binary. Undo: revert.

### F8 Pages on demand (after F7)
Files: `src/web/lib/lazy.page.tsx` (new), `src/web/app.routes.tsx`, `src/web/lib/build.watch.ts`, `test/open.command.test.ts`, `test/shell.routes.test.ts`, `test/settings.routes.test.ts`, `test/web.market.test.tsx`, `test/web.inbox.test.tsx`, `test/web.shell.test.ts`, `test/browser.history.web.test.tsx`, `test/web.browser.page.test.tsx`.
```ts
lazyPage<P>(name: string, load: () => Promise<ComponentType<P>>): ComponentType<P> & { preload(): Promise<void> }
```
- Keeps `el.type.name`, which these tests check, and renders synchronously once loaded. The landing page stays static. Other pages preload at low priority after first paint.
- A missing chunk in an old tab reloads once per server build, at the safe moment `build.watch.ts` defines, with its own mark beside the new-version one. No automatic reload when sessionStorage can't keep the mark.
- `memory.page.tsx` is only imported, not edited.
- Built: first load 1,017 KB gzip / 778 KB br (from 1,505 / 1,144). Open: the rest of the entry is the Workspace and the shell's own parts.
- Then the Workspace's panels and dialogs that are not on screen at first (Files/terminal/browser/changes panel, Tasks view, Notes panel, job sheet, folder dialogs) went the same way: 1,028 KB to 909 KB gzip (Bun 1.4.2). Not moved: people chat, Telegram and device pairing (owner-only areas), the screenshot editor, the agent-file dialog.
- Risk: a brief blank on a very early click. Undo: static imports again.

### F9 Compress API answers (installable alone)
Files: `src/server/api.gzip.ts` (new), `src/server/dashboard.serve.ts`, `test/api.gzip.test.ts` (new).
- `gzipJson(req, res)`: JSON over 2 KB only. Skip `/api/session`, streams, 206 and already encoded answers.
- Tests: each skip case; same body after decoding; ETag kept. Undo: remove the call.

### F10 Topics on the server
Files: `src/server/topics.ts` (new), `src/server/managers.types.ts`, `src/server/managers.ws.ts`, `src/server/dashboard.api.ts`, `src/server/dashboard.meta.ts`, `src/commands/dashboard.sync.tick.ts`, `test/topics.test.ts` (new).
```ts
type Topic = "usage" | "managers" | "config" | "tasks" | "other"
topicOf(path: string): Topic // unknown = "other"
bump(t: Topic): void
versions(): { boot: string; v: Record<Topic, number> }
// ServerFrame (managers.types.ts:159) gains { type: "changed"; boot; v }
```
- Bump in `recordSync` and after a successful `mod.write` (`dashboard.api.ts:140`), so `api.routes.ts` is untouched. A write bumps its own topic and "other"; a write to a path without a topic bumps all; writes that repeat in normal use and change nothing a page reads (presence, speech, recording parts, note autosave, video, chat) bump nothing.
- A sync with a change bumps all but "config". The tick also checks `config.json` (bumps all) and `host/state.json` (all but "config") for writes by other processes.
- Tests: frame after `ready`; one frame per burst; failed write bumps nothing. Undo: revert; old clients ignore the frame (check in `managers.socket.ts`).

### F11 Topics on the client (after F5, F10)
Files: `src/web/lib/sync.meta.ts`, `src/web/lib/api.client.ts`, `src/web/lib/managers.socket.ts`, `test/sync.topics.test.ts` (new).
- `dataVersion` moves in steps of `DATA_STEP`, which tells a data tick from a retry or a page's own timer.
- A data tick whose topic is unchanged is skipped; retry always reads. Socket up: meta poll every 30 s. Reconnect or new boot id: refresh all. Safety refresh every 5 min.
- Risk: a wrong topic leaves a page old; the safety refresh limits it. Undo: revert; F10 may stay.

### F12 Speed limit in CI (after F8)
Files: `test/web.budget.test.ts` (new). Runs in the existing shards (`.github/workflows/ci.yml:44`).
- Gzip bytes of entry, its static imports, landing page and CSS: ≤ 1,001 KB (measured 909 KB + 10 %; 350 KB was not reached).
- `recharts` and Monaco are not in the entry's static imports.
- Replay A→B→A with a fake fetch and a virtual clock: the return needs 0 requests before content; never more than 5 GETs at once. No wall clock, so a loaded runner can't fail it. (`test/web.replay.test.tsx`)

## Order and parallel groups
1. **F0, F1, F4, F9** together
2. **F2, F3, F7** together
3. **F5, F8, F10** together
4. **F6, F11, F12** together

No file is in two tasks of one group. Install after each group. F1-F3 fix page switches, F5 reloads, F7-F8 the first open. No task touches the other team's files.

## Proof
- Per task: its test file, `claude-manager test --changed`, `bunx tsc --noEmit`.
- After groups 1-4, on a QA build (`bun run build --out dist/qa/claude-manager`) at 80 ms / 20 Mbit/s: first open < 1 s, reload content < 0.5 s, page switch at once, one session request, request count against today's 118-148.
- Through cloudflared: `content-encoding` intact, `changed` frames arrive.
- One release note under `changes/` per installed group.

## Open points
- F0 (a)-(d) are unproven, including embedded files on Windows.
- The 350 KB budget is a target, not a measurement.

## Decided by the manager (25 Dec)
Paired phones may keep the last view: allow-list only (names and numbers, never chats), 24 h, cleared as in D2. Reversible in F5 (skip storing when `paired`).
The chat itself is not in the kept view, so its first content after a reload is measured on its own; F7 has to bring it under 0.5 s. Since docs/plans/chat-keeps.md the per-tab copy has room for the last chat (`chat:<id>`); step 2C there fills it.
