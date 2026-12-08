# Spec: Workspace shows off managers, divisions and their bots

Owner order 2026-12-04, with screenshots: the agent picker reverts to "Claude" after choosing the "pencari data" team; nothing shows which bots are used or working; no context left, no team info; no bypass-permissions option; old chats in Recents can't be cleared or deleted. "The UI should be more interactive, informative and impressive; lead with the manager and agent-bot features."

## A. Agent selection bug (root cause first)
Choosing Manager or a hired division in the agent chip and then sending must start that agent. Today it falls back to plain Claude. Find why (state reset on send, the chip value not passed to startChat, or the server ignoring it), fix it, and pin it with a test. The choice is remembered per project, like the model.

## B. Team panel: who is working
- **Header:** when the chat runs a manager or a division, the header shows a team badge (division name and face/avatar, and how many bots it has). A click opens a Team view.
- **Team view** (a new tab next to Files / Editor / Changes, or a popover from the badge, whichever fits the redesign):
  - each bot's face, name, role and one-line purpose;
  - live state per bot: idle, working (with the current task in plain words and elapsed time), done, stopped;
  - the model each bot runs on and its spend so far;
  - Stop and Resume per worker where the Managers page already offers them.
  Reuse the existing Managers-page data and APIs; no new tracking.
- **In the chat:** when the manager hands work to a bot, show a compact "Delegated to <face> <name>: <task>" card with live status, which expands to that bot's steps. When several bots run at once, show a small row of their faces with a working pulse above the composer.
- **Context and spend:** a compact meter in the header or composer, e.g. "Context 62% left" (with a ring), plus this chat's cost, with a tooltip for details. Use the existing context and usage data the host already has.

## C. Modes
The mode chip lists every Claude Code permission mode, including **Bypass permissions** (`bypassPermissions`) with a warning colour and a one-line explanation. Each mode is labelled plainly. Selecting it switches live, as the other modes do. If Claude Code refuses it (for example when it is disabled by settings), the chip says why.

## D. Recents housekeeping
- Every chat in Recents, open or past, has a ⋮ menu with Rename and Delete.
  - Delete on a past chat hides it from Recents and archives the session. This uses the existing `sessions archive`, which is reversible; the transcript stays on disk.
  - A Rename on a past chat is stored locally.
- Each date group ("Older", "Previous 7 days" and so on) has a "Clear" action, with a confirm that names the count.
- Multi-select with Shift/⌘-click, then Delete selected.
- An "Archived" filter at the bottom of the rail lets you restore a chat.

## Quality bar
- Consistent with the redesign in `PLAN/plan.workspace.ui.md`: dark and light, 390 px, keyboard and ARIA, small tasteful motion with reduced-motion respected.
- No new dependency. Files within the limits. English copy.
- Screenshots: a team chat with two bots working, the Team view, the context meter, the mode menu with Bypass, Recents with the menu and the Clear confirm.
