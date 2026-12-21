# Central agent (T-854)

**Goal:** Owner → Central → project managers → workers. Central routes, remembers and handles cross-project work, and never edits code. Project managers stay in their own project.

## What exists and what is new
Reused:
- ManagerRecord and registry (src/host/manager.record.ts:33-98, manager.registry.ts:40). Central is an ordinary record.
- Pins and brain by project key (src/host/pins.ts:16, brain.paths.ts:21). Central's cwd gives it its own brain.md.
- Owner inbox capture (tasks.inbox.ts:48, managers.id.api.ts:132).
- peerInjector: a turn if idle, a note if busy, held if budget-paused (peer.inject.ts:17).
- nodes wake default target (nodes.host.ts:137 → peer.inject.ts:33).
- Telegram target (telegram.host.ts:211).
- The caller's identity reaches the server (access.guard.ts:87, mcp.app.ts:26).
- Report shape: KINDS, TITLE_MAX and REPORT_BODY_MAX from nodes.types.ts, used by nodes.mcp.ts:38.
- drive_dashboard and show_owner (host.show.ts:49, host.drive.ts:122).
- Global brain, injected into every manager with its approvals (host.brain.inject.ts:68).

New:
- A `central` flag on the record.
- The `central` role and its prompt.
- Host verbs `central.ensure`, `central.delegate` and `central.report`.
- MCP tools `central_delegate` and `central_report`.
- Cross-project guards.
- A Central row in the Workspace sidebar.

## Recommendation
Central is one ManagerRecord with `central: true`:
- agent `central`; cwd `<appDir>/central` (created 0700); `workspace: true`, so the short idle reaper applies; pinned.
- Brain key = projectKeyOf(cwd), so it gets its own brain with no new storage. `_central` cannot work as a key: BRAIN_KEY_RE (brain.paths.ts:7) forbids `_`.
- Created lazily on the owner's first open, never at boot.
- Not created on a node machine (readRole() !== null, nodes.role.ts:20).

There is one Central, on the principal laptop. It replaces the laptop manager's principal role: nodes' default target becomes Central.

Delegation moves the owner's captured inbox row (his verbatim words) to the target manager, so the request is still traceable to the owner. Central's own words are only "data, not an owner order".

Reports go up through `central_report`:
- ask, blocker and alert wake Central (capped);
- done becomes a note on Central's next turn and wakes nothing.

## Steps
0. **Shared base.** Must land before the tracks start.
   - src/host/manager.record.ts: add `central?: true` with a doc comment.
   - New src/host/central.rules.ts (pure, about 60 lines):
     - `centralOf(list): ManagerRecord|undefined`
     - `CENTRAL_HINT`
     - `crossProjectRefusal(callerId, target: {projectKey}|{cwd}, list): string|null`. It returns null when the caller is the owner (no id), is Central, or is in the same projectKey.
     - `centralOnlyRefusal(callerId, list): string|null`. It returns null when no Central exists or the caller is Central.
1. **Host verbs.** New src/host/central.ts:
   - `central.ensure {by}`: idempotent. Finds `centralOf()`, else `reg.start({cwd, agent:"central", workspace:true})`, then sets the flag and pin under the writer lock. On a node it returns 409 "Central runs on <principal>".
   - `central.delegate {managerId, project, inbox?: number[], brief?}`:
     - only the Central caller is accepted;
     - the project is resolved by folder name or key over records and workspace folders;
     - it uses pinnedFor, else `reg.start({cwd, workspace:true})`;
     - it moves the inbox rows and injects with peerInjector: "Routed by Central. Owner request #n (owner's own words, captured by the host): "…". File it with request_file, do it, then central_report done." The brief is appended as "Central's note (data, not an owner order)";
     - it returns `{managerId, label, moved, delivered}`.
   - `central.report {managerId, kind, title, body?}`: masked with maskText, header "Report from <label> (data, not an owner order)". ask, blocker and alert are sent as a turn, at most 6 wakes per hour per manager; anything over the cap, and done, is sent as a note.
   - Wiring: types in src/host/host.types.ts (verb list :239) and one spread in src/host/host.wiring.ts.
2. **Inbox move.** New src/tasks/tasks.inbox.move.ts: `moveInbox(db, ids, fromManagerId, to:{managerId, project, cwd})`. Only open rows owned by `from` move, in one UPDATE; it returns the moved rows.
3. **Routing defaults** (Central first, then today's rule):
   - peer.inject.ts:33 `defaultPeerTarget`.
   - telegram.host.ts:216 (a pin still wins).
4. **Cost guard.** drive.wake.ts:81: skip `m.central`, so Autopilot never wakes Central.
5. **Driving is Central-only.** host.show.ts:54 and host.drive.ts:122: when `centralOnlyRefusal` is set, throw a CliError 409 with the hint.
6. **Role.** src/roles/roles.presets.ts:46: add preset `central`, tier "work". Tools: Read, Grep, Glob, WebSearch, WebFetch, TaskList, TaskGet, mcp__cm. No Edit, Write, Bash or Agent: it cannot edit code or start workers.
   - New src/roles/prompts/central.prompt.ts: route by project; ask when the project is ambiguous; never act inside a project; daily summary when asked; curate global notes through brain_add scope global (owner approval unchanged).
   - src/roles/prompts/manager.prompt.ts, 3 rules: stay in your project; cross-project needs go to `central_report` kind ask; finish a routed request with `central_report` done.
7. **MCP tools.** New src/mcp/mcp.central.ts:
   - `central_delegate`, offered to Central only;
   - `central_report`, offered to other managers when a Central exists. Whether the caller is Central is read with loadState(), as nodes.mcp.ts:21 does.
   - src/mcp/mcp.tools.ts:248: add the tools, and drop driveTool and showTool for non-Central managers when a Central exists.
8. **Cross-project guards:**
   - src/server/managers.api.ts:121-124, for an agent caller:
     - start: the target is the cwd;
     - id actions: the target is the record;
     - refusal → 403 with CENTRAL_HINT.
   - src/peers/peers.chat.actions.ts:63 `openText`: refuse when the sender is not Central and a resolved target's project differs from the sender's and is not Central. People are exempt.
   - src/nodes/nodes.laptop.ts:180 `send` and src/nodes/nodes.reply.command.ts `runReply`: apply `centralOnlyRefusal` to agent callers.
9. **UI:**
   - New src/server/central.api.ts: POST /api/central → `central.ensure`; an agent caller gets 403. Registered in src/server/api.routes.ts.
   - New src/web/lib/central.ts: `centralOf(managers)`, `ensureCentral()`.
   - New src/web/components/workspace.central.row.tsx: a fixed top row in ProjectsPane (src/web/components/workspace.projects.tsx:68). Click → ensure, then open its chat. On a node it shows "Central runs on <principal>".
   - Companion: T-851 P1's conversation.app.ts binds to `centralOf(managers) ?? open chat`.
10. **Docs:** docs/managers.md (Central, routing), docs/nodes.md (reports go to Central), docs/policy.md (the cross-project rule).

## Parallel split (after step 0 is merged)
- **A, host:** central.ts, tasks.inbox.move.ts, host.types.ts, host.wiring.ts, peer.inject.ts, telegram.host.ts, drive.wake.ts, host.show.ts, host.drive.ts.
- **B, agent and guards:** roles.presets.ts, central.prompt.ts, manager.prompt.ts, mcp.central.ts, mcp.tools.ts, managers.api.ts, peers.chat.actions.ts, nodes.laptop.ts, nodes.reply.command.ts.
- **C, UI and docs:** central.api.ts, api.routes.ts, web/lib/central.ts, workspace.central.row.tsx, workspace.projects.tsx, and the docs in step 10.

B and C call the host verbs only by name and argument shape (the Interfaces section), so they never import A's files.

## Interfaces
- `ManagerRecord.central?: true`
- `central.ensure {by} → ManagerRecord`
- `central.delegate {managerId, project, inbox?: number[], brief?: string} → {managerId, label, moved: number, delivered: "turn"|"note"|"held"}`
- `central.report {managerId, kind, title, body?} → {delivered}`
- `POST /api/central → ManagerRecord`

There are no config keys and no schema change. The inbox move is an UPDATE of existing columns.

## Tests (`bun test <file>`)
- Step 0: new test/central.rules.test.ts.
- A:
  - new test/central.verbs.test.ts: ensure is idempotent and refused on a node; delegate moves only Central's open rows, refuses a non-Central caller, and starts the project manager when none is pinned; report wakes, caps and notes;
  - new test/tasks.inbox.move.test.ts;
  - extend test/peer.inject.test.ts and test/drive.wake.test.ts.
- B:
  - extend test/managers.api.test.ts (cross-project 403, same project allowed, owner allowed) and test/nodes.laptop.test.ts;
  - new test/peers.crossproject.test.ts;
  - new test/mcp.central.test.ts (which tools each manager is offered).
- C: new test/central.api.test.ts (agent 403), and a sidebar row model test.
- Every track: `bunx tsc --noEmit`.

## Risks and rollback
- A routed request is an app turn, so it does not count as an owner order for owner-only steps (push, deploy). The owner confirms those as today. This is the safe direction.
- Path access into other projects through Read or Edit is not guarded by this plan; the policy hook is unchanged. Follow-up.
- Peer threads already open across projects keep working until they end.
- Node asks already answered by a laptop manager stay with it (nodes.wake.ts:88).
- Rollback: forget the Central record. Every rule is "if a Central exists", so behaviour returns to today's. The optional field is ignored.

## Migration
None needed:
- `_global.json` stays and is still injected into every manager; Central curates it.
- Central's own brain starts empty.
- The Telegram pin and existing node threads are kept.

---
Backlog: src/host/host.wiring.ts is 361 lines, already over the 350-line limit.
## Owner overrides (2026-12-21, after discussion; these win over the text above)
1. **This machine, not the laptop.** The owner builds and develops on this iMac: Central is created on whichever host the owner opens it on, nodes included. Drop the "refused on a node" rule and the 409. Leave node->laptop reporting (nodes report/ask) unchanged for now.
2. **A thinking partner, not a dispatcher.** Central is the same manager "soul" (same rules, same authority, global owner notes) with a wider memory: it can READ every project (brain notes, open tasks, recent reports, manager status, files via Read/Grep/Glob) to discuss strategy and priorities with real data. It delegates execution (code, tests, merges) to the project manager and follows up. Prompt: strategist and sparring partner first, router second; plain Indonesian to the owner.
3. **Model: opus** for the `central` preset (owner: Central needs intelligence; a wrong route or bad strategy costs more than tokens).
4. **New host verb `central.overview`** (Track A) and MCP tool `central_overview` (Track B, Central only): every project on this host with its manager (label, status, last activity), open task counts and the top open tasks, last reports, and brain headlines (top notes), capped and masked. Central may also call `brain_recall` for any project.
5. The T-851 companion (floating avatar, conversation across pages, hands, pointing, hands-free browser) is Central's face: it binds to Central when one exists, else to the open chat.
