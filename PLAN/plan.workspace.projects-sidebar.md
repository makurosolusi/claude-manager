# Spec: Workspace projects as a sidebar with groups (Orca-style)

Owner, 2026-12-06, with a screenshot of the Workspace project dropdown:
> "Add the ability to create tags or groups, then drag and drop the grouping or tags, and edit and delete them. It shouldn't be a dropdown anymore but stay like a sidebar that can be minimized. Mark which one is selected, and show an icon or loading for the ones working. Like Orca: copy its industry-standard UI, UX, detailing and flow."

Builds on fix/workspace-restore (last project and chat remembered, URL state). It starts after that branch merges.

## Target
1. **Projects pane** in the Workspace rail, replacing the dropdown.
   - A vertical list of projects with a project search ("Find a project", ⌘P / Ctrl+P focuses it).
   - Below it, the chats for the selected project, as today.
   - The pane collapses to an icon strip (project initials/avatars plus status dots) with a toggle and ⌘\-style shortcut. The collapsed state is remembered.
   - "Open folder…" (⌘O) and "New project…" stay, as buttons at the top of the pane.
2. **Groups (tags).**
   - The owner creates groups ("+ New group", or a row's menu → "Move to group" → "New group…").
   - Rename and delete inline: double-click or F2 renames; the menu has Rename, Change colour, Delete. Deleting a group moves its projects to Ungrouped, with a confirm and Undo.
   - Each group has a colour dot, collapses and expands (state remembered), and shows a count.
   - A project belongs to at most one group. "Ungrouped" sits last.
   - If tags as multi-labels are wanted later, keep the data shape open: `groupId`, not an array, for v1.
3. **Drag and drop.**
   - Drag a project onto a group header to move it, between projects to reorder, or onto "Ungrouped".
   - Drag a group header to reorder groups.
   - Show a clear drop indicator line and a highlighted group.
   - Keyboard alternative: the row menu "Move to group" plus Alt+↑/↓ to reorder.
   - Touch: long-press to drag, or use the menu.
4. **State markers.**
   - Selected project: an accent bar plus a filled background, with `aria-current`.
   - **Working:** a spinner or pulse on a project with a running turn in any of its chats, or a running manager or worker in that folder.
   - **Needs you:** an amber dot when a chat is waiting for approval or input.
   - Unread: a small dot when a chat finished while you were elsewhere.
   - The same markers show in the collapsed strip and on group headers as an aggregate (any child working).
   - Use the live data that already reaches the page (workspace chats status, managers and workers API, websocket); no polling per project.
5. **Detailing**, aimed at the level of Orca, Linear and VS Code:
   - 32 px rows, a muted path on hover (tooltip), the folder name in bold, a branch name if it's a git repo (cheap, already known?), and relative "active 5m ago".
   - Row hover actions: ⋯ menu, New chat.
   - Empty group state; search highlights matches and auto-expands groups.
   - Dark and light, 390 px (the pane becomes a drawer), reduced motion, full keyboard and ARIA tree semantics (`role="tree"`, `treeitem`, `aria-expanded`).
6. **Persistence.**
   - Groups, membership, order and colours are stored server-side in the claude-manager app dir (a small JSON store through an existing atomic-write helper), so they survive browser or device changes.
   - Exposed via `GET`/`PUT /api/workspace/groups` with an etag. Owner-only writes; agents can't change them. Privacy mode masks paths but the group names show.
   - Collapsed UI state stays in localStorage.
7. **Research Orca first:** check Orca's public site, repo or screenshots for its project sidebar (grouping, markers, collapse, drag affordances) and match its patterns where they fit. Cite what you copied.

## Constraints
- No new dependency (HTML5 drag-and-drop plus pointer events; there is already a tree and drag code in workspace.tree*).
- Components ≤300 lines, English, errors with context, and the fast loop.

## Acceptance
- Screenshots (1440 dark and light, collapsed, 390 drawer):
  - groups with markers (one project working, one needing you);
  - a drag in progress;
  - rename inline;
  - the delete confirm.
- Tests: the store and API (etag, owner-only, privacy), group CRUD, reorder and move logic, the marker aggregation, keyboard moves.
- Full suite green, review, install locally. No release until the owner orders it.

## Orca reference (owner's screenshot)
Screenshot: `/private/tmp/claude-501/-Users-bip-Documents-makuro-solusi-claude-smart-model/9826750f-d90c-4e46-82cb-fb8ba7acb3f8/scratchpad/ref/orca-workspaces.png`. Match these patterns:
- **Pane header:** "Workspaces" with a collapse chevron, and on the right:
  - a bell with an unread count (needs-you / attention);
  - a filter icon with a badge (active filters: status, group);
  - add folder (Open folder…);
  - "+" (New project or chat).
- **Group header:** a ring icon and the group name in bold (for example "makuro-solusi"). When no explicit group exists, a sensible default can be the parent folder, which the owner can edit or override.
- **Project row, on one line:**
  - a left status glyph: yellow spinner = working, green dot = active/live, git-branch glyph = idle repo;
  - a repo chip (folder icon or avatar plus the folder name, muted, truncated);
  - the project or branch name;
  - a small home icon for the main checkout (worktrees show their branch);
  - a plug icon when a manager or session is connected;
  - relative time right-aligned ("1m", "40m", "4h", "2d").
- **Selected project:** a rounded card with a light border and background around the row and its sub-rows.
- **Sub-rows under a project:** its latest or active chats.
  - Left: a status glyph (spinner working, dashed ring pending or queued, check done, grey dot idle).
  - Then the agent/bot face, the chat title (bold if unread), " - Idle" when idle, the model name muted ("claude-opus-5-5"), "+N" more running (with a spinner), a red timer icon when it's stalled or waiting long, and the time on the right.
  - Show at most 1–2 sub-rows per project, with "+N" for the rest.
- **Density:** compact rows (about 28–32 px), muted secondary text, icons 14–16 px, generous left alignment, no heavy borders.

## Extra features (owner: "add what's needed; research first")
Research: an analyst compared Orca, Conductor, Claude Code desktop, Cursor 3, Codex, Zed, Warp and Linear (sources in the manager's notes).

**Add in v1:**
1. **Attention inbox** (the header bell): one list of "needs you" plus "finished while away", newest first. Clicking an item opens the chat. An item clears when its state resolves, not only on click (avoids Cursor's stale-dot bug).
2. **Unread state** stored server-side (last-seen per chat), so it works across devices. Unread titles are bold and the project shows a dot; "Mark as unread" is in the row menu.
3. **Pin** projects and chats (pinned on top). Sort modes: Manual (drag), Recent and Name.
4. **Filters**, visible in the pane header with a badge: status (working, needs you, idle), group, and hide idle >N days.
5. **Worktree rows** under their repo: the branch as the name, a home icon on the main checkout. Fold worktrees as the Projects page already does.
6. **Git chip:** branch, plus a dirty dot. Cache it and refresh on focus, never poll per row.
7. **Today's cost** per project, muted on hover or on the row, from the existing usage data (one aggregate query).
8. **Shortcuts:** ⌘1–9 jumps to the Nth visible project; a shortcut for "next needs-you"; ⌘P to find.

**Later (not v1):** auto-archive (PR merged or N idle days); "Open in editor or terminal" (needs a safe local launcher).
**Don't copy:** cloud or remote entries, kanban status boards, mobile push, hover-only filters, auto-renaming, multi-user features.
