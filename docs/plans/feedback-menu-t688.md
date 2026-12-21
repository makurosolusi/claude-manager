# Feedback menu (T-688)


### Current state
- The inbox sits in Settings: `src/web/components/settings.feedback.tsx:182-185`, using `FeedbackInbox` (`src/web/components/feedback.inbox.tsx:66`). Each row offers Take, Release and Resolve; there is no Ask (`:40-42`). Wired up at `src/web/components/settings.sections.tsx:221`; registry entries at `src/web/lib/settings.registry.ts:103-104`.
- API: `src/server/feedback.api.ts:20` (`GET/POST /api/feedback/inbox`, owner only, this computer or the owner's ssh tunnel only) and `src/server/feedback.api.run.ts:58-69`. The inbox is filtered by `knownProjectKeys()` (`src/feedback/feedback.projects.ts:13`).
- Client: `src/feedback/feedback.inbox.ts:62` (`fetchInbox`), `:71` (`inboxAction`), `:87` (`refreshNewCache` writes `new.json`; the host runs it every 10 min, `feedback.host.ts:36,53`).
- The feedback server already has `GET /v1/inbox/:id` (body, occurrences, comments) at `feedback-server/src/inbox.route.ts:54`, but the client never uses it. The server merges repeats into one report (`count`, occurrences). Resolve takes only a `note` (`feedback-server/src/validate.admin.ts:72`), and there is no reopen route.
- CLI: `src/feedback/feedback.command.ts:11-14` has inbox, take, release, resolve and status; there is no `show`. The only MCP tool is `feedback_send` (`src/feedback/feedback.mcp.ts:9`).
- The manager is told at session start: `src/feedback/feedback.context.ts:21`, read from `new.json`.
- Nav: `src/web/lib/shell.routes.ts:23-28` (Inbox tabs, `hideWhenEmpty`, where unknown counts as shown, `:99-106`). Presence: `src/web/lib/use.nav.presence.ts:62-75`. Counts: `src/web/lib/nav.live.ts:18`. Tab badge only on the first tab: `src/web/components/shell.section.tabs.tsx:47`. The palette lists hidden tabs too: `src/web/lib/palette.sources.ts:60-63`.
- Owner message to a manager: `routeIdAction` (`src/server/managers.id.api.ts:165`) runs the host `send` and then `tasks.capture` (`:113-131`). That stores a `task_inbox` row with `msg_uuid` and later `task_id` (`src/tasks/tasks.inbox.ts:21,46,107`). `withHost` and `actedBy` are exported (`src/server/managers.api.ts:96`, `src/server/devices.store.ts:217`). A note-to-manager example: `src/web/lib/notes.actions.use.ts:59-65`.
- Agent detection for the CLI: `callerOf()` (`src/control/control.caller.ts:43`).

### Steps
**A. Feedback core and CLI (`src/feedback/*`, `docs/feedback.md`)**
1. `feedback.view.types.ts`:
   - add `newCount: number` to `FeedbackView`;
   - add `InboxDetail = InboxItem & { body: string; note: string | null; occurrences: {body: string; cmVersion: string; createdAt: number}[]; comments: {author: string; body: string; createdAt: number}[] }`;
   - add `InboxRow = InboxItem & { place: {folder: string; managerId: string|null; managerName: string|null} | null; asked: {managerId: string; at: number; task: {id: number; status: string; commits: string[]} | null} | null }`.
2. `feedback.inbox.ts`: add `fetchItem(id): Promise<InboxDetail>` calling `GET /v1/inbox/:id` through the existing `reader()`. Clean the text the same way `toItem` does; body capped at BODY_MAX.
3. `feedback.context.ts`:
   - add `readNewCount(): number`, the sum of the fresh cache;
   - change the line to: "…Read one with `feedback show <id>`. Discuss with the owner before you take one. Resolve with `--note` naming the commit or T-n."
4. `feedback.status.ts`: `localView()` adds `newCount: readNewCount()`.
5. New `feedback.links.ts`: `recordAsk(id, managerId, uuid)` and `readAsks(): Record<number, {managerId, uuid, at}>`. File is `feedbackDir()/links.json`, mode 0600, atomic tmp+rename like `refreshNewCache`, newest 500 kept. A missing or broken file reads as `{}`.
6. New `feedback.owner.ts`: `placesOf(keys): Record<string, Place>`. For each key: match `knownProjectCwds()` by `projectKey`, then the `loadState().managers` in those folders. Prefer pinned, then not exited, then newest. `folder` = the folder name only, never a path.
7. New `feedback.ask.ts`: `askText(d: InboxDetail): string`, at most 1,900 characters (task inbox cap 2000, `tasks.types.ts:241`). Content:
   - a header line with id, kind, count and title;
   - `FEEDBACK_DATA_HEADER`;
   - the body cut to about 1,200 characters;
   - "Read it fully with `claude-manager feedback show <id>`. Tell me the likely cause and your plan, and wait for my OK before any code. After I agree: `feedback take <id>`; when merged: `feedback resolve <id> --note \"Fixed in T-n, commit <sha>\"`."
8. `feedback.command.ts`:
   - add `show <id> [--json]`, printing `{untrusted: true, notice, item}`;
   - for `resolve` when `callerOf().agent`: require a `--note` matching `/\bT-\d+\b|\b[0-9a-f]{7,40}\b/i`, otherwise a CliError "a manager resolves with evidence…".
9. `docs/feedback.md`: describe Inbox › Feedback, Ask manager, `show`, the resolve-evidence rule and `#fb` mentions.

**T. Look up a task by message id (tasks files and `host.types.ts`)**
10. `src/tasks/tasks.inbox.ts`: `tasksByMessage(db, uuids)` returns `{uuid, taskId, status, commits}[]`. It joins `task_inbox` to the task and the commits of `runsOf()`. At most 200 uuids.
11. `src/tasks/tasks.verbs.types.ts`, `src/tasks/tasks.host.ts:155,225`, `src/host/host.types.ts:232,243`: add the read-only verb `tasks.byMessage {uuids: string[]} -> {items}`.

**B. Server API (`src/server/feedback.api.ts`, `src/server/feedback.api.run.ts`)**
12. `GET /api/feedback/inbox` returns `{items: InboxRow[]}`:
    - enrich items with `placesOf` and `readAsks`;
    - one `tasks.byMessage` call for the asked items;
    - if the host is down, `task` is null and the call never fails because of it.
13. New `GET /api/feedback/inbox/item?id=N` returns `InboxDetail`.
14. New `POST /api/feedback/ask {id}`:
    - steps: `fetchItem`, then `placesOf`, then the uuid and `askText`, then `withHost(() => routeIdAction('/api/managers/<id>/messages', {text, uuid}, actedBy(req), true), ensureHost, false)`, then `recordAsk`;
    - answers `{managerId, managerName, uuid}`;
    - with no manager: 409 `{code: "no-manager", folder}`;
    - same guards as the other routes (owner only, this computer or tunnel; agent gets 409).
15. After a successful `POST inbox`, run `void refreshNewCache()` so the count drops right away.

**N. Nav (web lib and shell files)**
16. `src/web/lib/shell.routes.ts`:
    - `PresenceKey` gains `"feedback"`;
    - `NavTab` gains `showWhen?: PresenceKey` (shown only when it is `true`);
    - `shownTabs` respects it;
    - add the tab `{path: "/feedback", label: "Feedback", showWhen: "feedback"}` to Inbox after Telegram.
17. `src/web/lib/use.nav.presence.ts`: KEYS gets `feedback`; `getFeedback()` sets `{feedback: v.reader.via !== null}`. A failed read (tunnel or agent) sets `false`.
18. `src/web/lib/nav.live.ts` and `src/web/lib/use.nav.live.ts`: the Inbox count = waiting messages + `newCount` (word stays "waiting").
19. `src/web/components/shell.section.tabs.tsx`: a badge on the Feedback tab with `newCount`. `src/web/lib/palette.sources.ts`: skip tabs that have `showWhen`.

**W. Page and Settings cleanup (web page, components and client)**
20. `src/web/lib/feedback.client.ts`: add `getItem(id)`, `askManager(id)`, `useNewCount(tick)`; `getInbox` returns `InboxRow[]`.
21. New `src/web/pages/feedback.page.tsx`, adding the route in `src/web/app.routes.tsx`:
    - filters New (default), Taken, Done, All;
    - grouped by project folder, with a manager chip linking to `#/workspace?chat=`;
    - without a token: one line plus a link to Settings › Feedback (Advanced).
22. `src/web/components/feedback.inbox.tsx`, reworked as `InboxRow`. Actions in order:
    - **Ask manager:** after a send, the notice "Sent to <name>. Open the chat". When already asked: "Asked <name> 2h ago · Open chat · Ask again". On 409 no-manager: "Start a manager in <folder>", linking to Workspace with that folder.
    - **Take / Release.**
    - **Resolve:** when `asked.task` is done with commits, show "Fixed in T-n (abc1234) · Resolve with this", with the note filled in.
    - **Details:** opens body, occurrences and comments, shown as plain text.
23. `src/web/components/settings.feedback.tsx`: remove the Inbox group and move `TokenField` into `AdvancedFold`. `src/web/lib/settings.registry.ts:103-104`: drop `feedback-inbox`, and the reader help says "Shows Inbox › Feedback".

**D. Composer `#fb` picker (wave 3)**
24. New `src/web/lib/workspace.feedback.pick.ts` (pure):
    - `fbQuery(text)` matches `/(^|\s)#fb(\d*)$/`;
    - `filterFb(rows, q, managerId)` puts this chat's manager first and caps at 8;
    - `fbInsert(row)` gives `feedback #123 ("<title>"; read it with claude-manager feedback show 123) `.
25. New `src/web/components/workspace.feedback.menu.tsx`, copying the listbox from `workspace.slash.tsx`. `src/web/components/workspace.composer.tsx` (about +15 lines): it activates only when `useNavPresenceValue().feedback === true`, and loads `getInbox("")` once when it opens, keeping it for 60 s.

### Waves (files owned)
- **Wave 1:** A owns `src/feedback/{feedback.view.types,feedback.inbox,feedback.context,feedback.status,feedback.command}.ts`, the new `feedback.{links,owner,ask}.ts` and `docs/feedback.md`. T owns `src/tasks/{tasks.inbox,tasks.host,tasks.verbs.types}.ts` and `src/host/host.types.ts`.
- **Wave 2:** B owns `src/server/feedback.api.ts` and `src/server/feedback.api.run.ts`. N owns `src/web/lib/{shell.routes,use.nav.presence,nav.live,use.nav.live,palette.sources}.ts` and `src/web/components/shell.section.tabs.tsx`. W owns `src/web/lib/feedback.client.ts`, `src/web/components/feedback.inbox.tsx`, `src/web/components/settings.feedback.tsx`, `src/web/lib/settings.registry.ts`, `src/web/app.routes.tsx` and the new `src/web/pages/feedback.page.tsx`.
- **Wave 3:** D owns `src/web/components/workspace.composer.tsx` and the new `workspace.feedback.{pick.ts,menu.tsx}`.

### Tests (`claude-manager test --changed`; `bunx tsc --noEmit`)
- **A:** `test/feedback.inbox.test.ts` (fetchItem against the fixture), new `test/feedback.links.test.ts`, new `test/feedback.ask.test.ts` (≤1,900 characters, header present), a command test that an agent resolve without evidence is refused, and `test/feedback.status.test.ts` for `newCount`.
- **T:** a `tasksByMessage` case in the existing tasks inbox test.
- **B:** `test/feedback.api.test.ts`. Cases: ask sends with owner=true and records the link; no-manager gives 409; an agent gives 409; items are enriched; the item route works.
- **N:** `test/shell.routes.test.ts` (`showWhen` hides on unknown or false and shows on true), `test/web.nav.sections.test.tsx`, `test/palette.nav.test.ts`.
- **W:** `test/web.feedback.test.tsx` (Ask comes first, Resolve with this, the no-token text), `test/settings.registry.test.ts:101` updated.
- **D:** new `test/workspace.feedback.pick.test.ts`.
- No test may call the real feedback server; use `test/feedback.fixture.ts`.

### Risks and rollback
- Report bodies are written by other people, so they can carry prompt injection. The data header goes on every message and every `show`, the text is cleaned, and the inserted mention carries only the title.
- Ask goes to a stopped or suspended manager: the same path as the Workspace send (`withHost`). If no manager exists, the owner gets a 409 with a link.
- A resolve cannot be undone from the client: the agent-evidence rule applies, and the owner sees "resolved by" on the row.
- The badge is up to 10 minutes old; the refresh after an action keeps it short.
- Rollback: drop the tab from `NAV_GROUPS` and restore `settings.feedback.tsx`. The new routes and the CLI verb only add things, and `links.json` can be deleted safely.

### Backlog (side findings)
- A manager MCP tool for feedback is not needed, since the CLI covers it. Revisit only if the permission rules block `claude-manager feedback` from Bash (not checked).