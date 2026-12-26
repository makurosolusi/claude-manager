# Dashboard UI/UX audit (T-1662, 2026-12-26)

An evaluation only: nothing was changed and no tests were run.

How it was looked at: a private copy of the dashboard run from source with invented data, at 1440x900 light,
390x844 light, and 1440 dark for seven pages (tasks, requests, usage, agents, protection, live, activity).
Pictures are in `/tmp/ux-audit/shots/` (`name.png` 1440 light, `m-name.png` 390, `d-name.png` dark).
The code was being edited by others at the same time, so a later picture may show a newer nav ("Devices").
Machine and Browser are left out (already being redesigned).

## 1. What the whole app gets wrong

1. **Numbers without a verdict.** Pages report and leave the judging to the user. Usage shows $4,759.86
   against a $15 daily limit and says nothing (`usage.png`, `d-analytics.png`). Also Sessions tiles "from 8
   prev 30d" (`sessions.png`), Projects (`projects.png`), Tools "92 Never used" with no action
   (`tools.png`), Division detail with four zeros (`divdetail.png`), the task drawer with four empty tiles
   (`drawer.png`), Memory "Learning" made of zeros and "not reported yet" (`brain.png`, `m-memory.png`).
2. **Problems shown without the fix.** 92% context used, no "compact" or "start fresh" (`sessdetail.png`,
   `live.png`); "Nobody was told" offers only Open (`tasks.png`); a blocked task has no Unblock and its
   reason is down in history (`drawer.png`); paused jobs have no Resume on the row (`jobs.png`); a failed
   "Continue in Workspace" prints a raw path error far from the row, with no fix button (picture
   `~/.claude-manager/browser/shots/b-5fcdb4fc-33-2026-12-26T00-33-35-506Z.png`).
3. **Developer text reaches the user.** Manager notices read "manager:5fcdb4fc-...-654984d85696 started job
   j1 ... or run claude-manager jobs pause j1" (`m-managers.png`). Project keys like
   `-tmp-ux-audit-Projects...` (`notes.png`, `m-notes.png`, `brainp.png` as the page title). Ids "r5:" and
   "Manager 5fcdb4fc" (`activity.png`, `d-logs.png`). Job title "Job j1" and a raw "Added by" id
   (`jobdetail.png`). An env variable name in a chat banner (`m-central.png`). Commands to type
   (`settings-models.png`, `protection.png`). Raw stop codes `end_turn`/`tool_use` (`sessdetail.png`).
   "Debt" (`managerswork.png`).
4. **Headers stacked on headers.** Team pages show nav item, top tabs, page title, then sub tabs, and on
   phone more than half of the first screen is gone before content (`m-agents.png`, `m-managers.png`,
   `managers.png` "Managers/Managers/Managers"). Jobs repeats the title inside the card (`jobs.png`).
   Settings on phone spends 250 px on eleven wrapped tabs (`m-settings.png`, `m-claude.png`). Other pages
   have no title at all (Tasks, `tasks.png`, `m-tasks.png`).
5. **Empty scaffolding and oversized chrome.** Six empty memory cards for one note (`brainp.png`); Central
   says "All clear" twice beside four empty sections (`central.png`); stat tiles push the list below the fold
   (`m-sessions.png`, `m-projects.png`, `m-analytics.png`); Bot faces spends the first screen on colour and
   size buttons (`m-faces.png`).
6. **Walls of text and endless pages.** What's new is 24,356 px (46,350 px at 390) with "360 unread"
   (`whatsnew.png`); Activity writes each reminder in 5-6 lines, text twice (`m-logs.png`); Protection is
   five long mode cards (`d-settings-protection.png`); Budget opens with a paragraph (`m-settings-budget.png`).
7. **The same control looks different on each page.** Filters: dashed "+ Source" chips (`agents.png`), pill
   chips (`reminders.png`, `d-logs.png`), bordered boxes (`m-whatsnew.png`), segmented bar (`tasks.png`).
   Selects: native on Claude Code and Name style (`m-claude.png`, `settings.png`), custom elsewhere. At
   least five stat tile designs (section 4).
8. **Icons with no words.** Workspace top bar and rail (`ws2.png`), the phone top bar with two bot circles,
   eye and chat icons on every page (`m-tasks.png`).

## 2. Page by page

Effort: S under half a day, M one to two days, L more.

| Page | Verdict | Main problem | Largest gain | Effort | File (`src/web/pages/`) |
|---|---|---|---|---|---|
| Workspace, new chat | weak | Crowded start; sign-in dialog blocks first load; "Not signed in" only small in footer | One composer first; sign-in as an inline step | M | workspace.page.tsx |
| Workspace, chat + Overview | weak | Title "Chat" under "central" though folder is acme/api; chat list says empty; widget subtitles cut to "N." | Real title; chat in list; widgets state a whole fact | M | workspace.page.tsx |
| Central | weak | Same "nothing waits" twice; four empty sections | Hide empty sections; lead with what is due or blocked | M | central.page.tsx |
| Tasks | good | No page title or visible New task; Blocked column off screen at 1440 | New task button; empty Backlog collapses | S | tasks.page.tsx |
| Task drawer | weak | Four zero tiles first; reason buried | Verdict line with Unblock/Start | M | tasks.page.tsx |
| My requests | good | Unlabelled red/green bar; "Asked 3 min ago" beside "3 min"; a done item says "in 1 min" | Label or drop bar, one time column | S | requests.page.tsx |
| Inbox | weak | Empty, yet two primary buttons (New message with nobody) | Hide New message until a person exists | S | inbox.page.tsx |
| Telegram | good | Disabled composer under the setup card | Hide composer until linked | S | telegram.page.tsx |
| Managers | poor | Raw id notices, mostly empty tiles, three "Managers" | One sentence per manager: doing what, needs what | L | managers.page.tsx |
| Live sessions | good | Nothing to do about 90%+ context; same button on every row | "Start fresh with summary" on red rows | M | live.page.tsx |
| Work overview | poor | Table of dashes, "Debt 0" | Merge into Managers rows | M | managers.page.tsx |
| Manager brain | poor | Raw key as title, empty cards with "0/15" | Show filled sections; one "Add" | M | brain.page.tsx |
| Agents | weak | Five header buttons; counts disagree (13 helpers, 12, 11); always-on checkboxes | One "Add agent" menu; one count | M | agents.page.tsx |
| Agent detail | good | Phone tabs cut off without a cue | Scroll fade | S | agent-detail.page.tsx |
| Divisions | weak | One card plus a huge second empty block | Compact "New division" card | S | divisions.page.tsx |
| Division detail | weak | Four zero tiles | Members and last work instead | S | division-detail.page.tsx |
| Roles | weak | A cost report under Team; raw role names; names clipped at 390 | Move to Usage; friendly names | M | roles.page.tsx |
| Hire | good | Primary button below fold at 390 | Smaller preview cards | S | market.page.tsx |
| Tools | weak | Big tiles do nothing | Tiles filter the list; "review 31 risky" | S | tools.page.tsx |
| Bot faces | poor | "Copy its ref" is a developer flow; huge controls | "Use for agent..." on click | M | faces.page.tsx |
| Scheduled jobs | weak | Paused: no next run, no Resume | Row has Resume and Run now | S | jobs.page.tsx |
| Job detail | weak | Title is an id | Job name, run now, last result | S | job-detail.page.tsx |
| Reminders | good | "Manager from chat" on every row | Show source only when it differs | S | reminders.page.tsx |
| Memory | weak | Learning table says nothing | One verdict sentence or hide | M | memory.page.tsx |
| Notes | weak | Raw project key; empty right pane | Project name; open last note | S | notes.page.tsx |
| Activity | poor | Log dump with ids and repeats | One line per event, grouped, expandable | M | logs.page.tsx |
| Sessions | good | Five tiles above the table | One summary line | M | sessions.page.tsx |
| Session detail | weak | No summary of what happened, no action | Outcome sentence plus Continue | M | session-detail.page.tsx |
| Usage | weak | No verdict; scrolls sideways at 390 (597 px wide) | "Over/within limit, X is the cause" | M | analytics.page.tsx |
| Projects | weak | Spend differs from Usage, hidden folders, unexplained | Say what is excluded | S | projects.page.tsx |
| Remotes | weak | Three manual SSH steps | Pick from SSH config hosts, test in place | M | remotes.page.tsx |
| Protection | weak | Wall of cards; a run-this-command line | Current choice in one line, "Change" opens rest | M | policy.page.tsx |
| Settings, General | good | Native "Name style" select | Use the shared select | S | settings.page.tsx |
| Models | weak | Tells the user to run a command | A button | S | settings.page.tsx |
| Budget | weak | Bare "Today $0.64 of $15.00"; text says "Off by default" while on | Bar, verdict, short help | S | budget.page.tsx |
| Claude Code | weak | Two tab rows plus settings tabs on phone | Own page or one tab row | M | claude.page.tsx |
| What's new | poor | Endless; sentences broken where a link became a button | Latest release only; inline links | M | whatsnew.page.tsx |
| Not found | good | `#/budget` lands here | Redirect old routes | S | not-found.page.tsx |

Also: navigation grouping (Work, Manage, Insight, Settings) is clear (`m-menu.png`); Cmd-K is good
(`cmdk.png`, `cmdk-results.png`); the new-job drawer is good (`jobform.png`, `jobform-err.png`); the empty
search on Sessions has a good Reset but keeps all-zero tiles (`empty.png`).

Bugs seen while looking:
- What's new drops the linked words: "restored for 7 days from [Open Machine]", "The now opens a page"
  (`m-whatsnew.png`; source `changes/browser-profiles-trash.improved.md`).
- Usage scrolls horizontally at 390 (597 px; measured). The other 30 phone pages measured 390.

## 3. Top 15 improvements, by impact

"New" marks a missing feature or smarter behaviour.

1. **New. A "Today" verdict at the top of Central:** what is done, stuck, due and over budget, each with its
   button. The user stops visiting six pages to find out.
2. **Plain language everywhere:** names instead of ids, keys, env names and commands. It reads as a product.
3. **New. Every warning carries its action** (start fresh, resume, unblock, tell someone). Press and done.
4. **New. Context rescue:** at 85%, offer "continue in a fresh chat with a summary". Saves work and money.
5. **New. Cost judgement on Usage and Budget:** against the limit, the biggest cause, a suggested cheaper
   tier. The number gains meaning.
6. **One shared header and one tab level per screen.** Content appears a third higher on phone.
7. **Activity as a digest:** one line per event, repeats folded, "since you last looked". Readable at a glance.
8. **What's new shows the latest release with three highlights** and fixes the broken sentences.
9. **New. One-press answers to "Nobody was told":** "Give to manager" on the row. Tasks start moving.
10. **Hide empty sections and zero tiles** (Central, drawer, Brain, Learning, Division). Less noise.
11. **Visible feedback on press:** row-level pending, success with Undo, errors beside the control with a
    "Choose folder" or "Retry" button. He knows what happened. (Seen failing on Continue only.)
12. **New. Job row shows last result and next run, with Run now and Resume.** Jobs feel alive.
13. **New. Faces and agents joined:** click a face, pick an agent. No ref copying.
14. **New. Session outcome summary** (asked, did, left open) on detail and hover. No transcript reading.
15. **Labels on workspace and top-bar icons** (words at desktop, fewer icons at 390). Findable controls.

## 4. Shared parts that differ

| Part | Today | Make it one |
|---|---|---|
| Page header | `page.header.tsx` in most pages; Tasks, Requests, Inbox, Central, Settings, Managers, the detail pages build their own | `PageHeader` with one tab level |
| Stat tile | `kpi.card.tsx` (Usage, Division, Sessions strip); different tiles in `tools.summary.tsx`, `project.summary.tsx`, `managers.summary.tsx`, the drawer | One `KpiCard`, compact variant, always clickable or a sentence |
| Filter row | `facet.filter.tsx`, `filter.chips.tsx`, `requests.chips.tsx`, `activity.chips.tsx`, `tools.chips.tsx` | Chips for one-of-few, facet for many; delete the rest |
| Section title | Small grey card label, uppercase fold ("ACTIVITY AND NUMBERS"), bold heading | One section title in `panel.section.tsx` |
| Card / row | `ui/card.tsx`, `panel.tsx`, own bordered blocks; table rows differ in height and action placement | One row: title, one meta line, state, one button, "⋯" |
| Empty state | `empty.state.tsx` is good, but Work overview, Central, drawer and Brain show dashes or "Nothing here" | Use it, or show nothing |
| Select | Native `<select>` (settings, drawer, scope) next to `choice.menu.tsx` and `ui/select.tsx` | One select |
| Notice bar | Env, leftover-process, job-started and due-reminder bars differ; the Machine one sits on Usage | `notice.bar.tsx`: one sentence, one button, on its own page only |

Paths are under `src/web/components/`.

## 5. Good, do not change

- Reminders: due banner with bulk actions, overdue group, quick add (`reminders.png`, `m-reminders.png`).
- My requests grouping "Left lying / Ready to check / Up next" with Continue and Done (`req.png`).
- Tasks "For the team" with Accept and Send back (`d-tasks.png`).
- Live sessions context bars, sorted, with icon and percent (`d-live.png`, `m-live.png`).
- Hire and Telegram empty states (`hire.png`, `m-telegram.png`).
- Cmd-K, the three-step job drawer with a stated reason for a disabled Create (`jobform-err.png`).
- Agent detail header and "Hand me / Don't hand me" (`agentd.png`).
- Settings General rows with plain explanations (`settings.png`); the phone nav drawer (`m-menu.png`).

## Not seen

Assistant replies in a chat (seed has none), approvals and "needs you", running workers, a linked Telegram,
remotes and markets with data, toasts and Undo, "⋯" menus, keyboard focus, errors after submitting a form,
read-only mode, Indonesian, a dark picture of pages other than the seven above. The Devices nav item that
appeared late was not audited. Findings about `/tmp` projects being hidden come partly from the demo setup.
The "installed binary" line on Protection is probably caused by running from source.
