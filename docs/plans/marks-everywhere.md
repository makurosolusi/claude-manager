# Marks everywhere: a picture before every state, project and other marker (T-1973)

Owner, 27 Dec 2026: in all widget cards some parts have no icon yet, though an icon makes them known at a glance instead of by reading;
the same for some parts outside the cards. His picture: "Asleep · 1 day ago", "Idle" and the project names in the People card.

Cause: round 1 and 2 (activity-marks.md) gave pictures to work and to headings. A state that is not work, a name (project, computer,
branch, model) and a badge could still be plain text, and nothing stopped a new one from being so.

## Rule
1. **A marker never stands as words alone.** A marker is: a state, a project, a computer, a branch, a model, a cost, a time that is due or
   lasted, a source (Telegram, voice, another manager), an empty or error note. Its picture stands left of the words, `gap-1` to `gap-1.5`.
2. **One meaning, one picture, everywhere** (table below). Never two pictures for one thing side by side: where a face, a row icon or a
   heading already shows it, no second one.
3. **Moving = busy now; still = everything else.** Work keeps `ActMark` / `StateMark`; a resting state is a still picture.
4. Not marked: words he or a robot wrote, "3 minutes ago" on its own or after a state, table cells whose column header names them, menu
   items, numbers in a count bubble, tags he made himself.
5. Size `size-3` in text up to 12 px, `size-3.5` above it; `shrink-0`, `aria-hidden`, muted, or the tone of the words beside it. A line keeps
   its height; when it gets narrow the words are cut, never the picture.
6. **It can't be forgotten:** `ToneBadge` requires `icon` (or `lead`); `icon={null}` only for a count, a version or a tag, and that is the
   whole list of exceptions. Names go through `ProjectName` and `DeviceName`.

## Table
| Meaning | Picture |
|---|---|
| idle: awake, nothing to do | cup (`Coffee`): new act `idle` |
| asleep | the Z of act `asleep` |
| offline | `WifiOff`: new act `offline` |
| waits for somebody else's answer | hourglass (act `helpers`, still) |
| working, waiting for you, failed, paused, done | as they are |
| stopped by you / ended | `CircleStop` / `CircleCheck` |
| project | `FolderGit2` (the projects page's own); a folder inside one `FolderOpen` |
| this computer or a linked one | `Laptop`; a server `Server` |
| branch, worktree | `GitBranch` |
| model | `Cpu` |
| cost | `Coins` |
| due, planned at | `Clock`; overdue `TriangleAlert` |
| lasted, runs for | `Timer` |
| Telegram / phone | `Send` / `Smartphone` |
| voice / picture / file | `Mic` / `Image` / `FileText` |
| helpers | `Bot` |
| nothing here | `Inbox`, or the card's own icon |
| could not read, old numbers | `TriangleAlert`; no connection `WifiOff` |
| new, update there | `Sparkles` / `Download` |
| default, recommended, in use | `Star` / `ThumbsUp` / `Check` |
| not allowed, blocked | `Ban`; private `Lock` |
| priority high / low | `ArrowUp` / `ArrowDown` |

## Steps
1. **Base + People card:** acts `idle` and `offline`; `src/web/components/name.mark.tsx` with `ProjectName` and `DeviceName`; the People card
   (states, projects, Central's own face).
2. Then at the same time, each in its own files: the other widget cards; the workspace around them; the other pages and `ToneBadge`.
