# Every page against the standard: what to fix (T-1522, part C)

A fresh-eyes audit on 2026-12-25 opened every menu page at 1440 and 390 px (some also at 320 and in light mode) and compared each with the
"Standard parts" table in `docs/ux.md` section 5 and the "smart app" foundation. No page scrolls sideways. 23 findings; ranked by what the owner notices first.
Paths are under `src/web/` unless noted.

## Order

| # | Page | What he notices | Fix | Where |
|---|---|---|---|---|
| 1 | Machine | On a phone a process name is one word per line; on a wide screen "Stop process" sticks out of the table | Stacked rows on a phone, an action column that fits | `components/machine.processes.tsx:67,102,152,158` |
| 2 | Agents | The filter says "Aktif 11, Mati 0", the cards say "Mati" | One status for filter and badge | `lib/agents.table.ts:57`, `lib/agents.owner.ts:147` |
| 3 | Budget | Three limits with the same cut-off name | Chat name, wide first column | `components/budget.limits.tsx:49,55`, `pages/budget.page.tsx:24` |
| 4 | Activity | The same six filters twice, one under the other | One row of filters | `pages/logs.page.tsx:67`, `components/activity.all.tsx:85-96` |
| 5 | Tasks | "no worker running for 28337 min" | "19 hari", in his language | `../board/work.state.ts:153` |
| 6 | About 10 pages, most Settings | Still English, or mixed ("Active 5 jam lalu") | Indonesian sentences through `words()`; menu, tab and common computer terms stay English | page files, `lib/settings.registry.ts:56` |
| 7 | Agents, Claude Code, Protection | Told to run a command | One button that does it | `components/agent.banner.tsx:9`, `lib/agents.owner.ts:45`, `components/claude.statusline.tsx:46`, `lib/policy.status.ts:25` |
| 8 | New manager | Must type an agent's name; focus lands on Close | Agent picker; focus the first field | `components/managers.new.form.tsx:34` |
| 9 | New reminder | "Kirim ke Telegram" ticked while Telegram is not connected | Off and disabled, with a link to connect | `lib/reminder.form.model.ts:67`, `components/reminder.sheet.tsx:102` |
| 10 | Every filter panel | Arrow keys scroll the page and the panel comes loose | Focus moves in; the panel follows its button | `components/facet.filter.tsx:36`, `components/ui/popover.tsx:29` |
| 11 | Settings | On/off drawn in three ways | One Switch | `components/settings.generic.tsx:148`, `settings.copy.select.tsx:14`, `settings.manager.drive.tsx:23`, `managers.autopilot.tsx:22`, `budget.limits.tsx:40` |
| 12 | Projects, Memory, Sessions | Sorting looks different on each page | `components/choice.menu.tsx` everywhere | `project.tree.toolbar.tsx:50`, `memory.list.tsx:43`, `sessions.toolbar.menu.tsx:21` |
| 13 | Notes, Remotes and others | One-choice filters look different, and show on an empty page | One FilterChips, hidden when there is nothing to filter | `notes.filter.tsx:70`, `remotes.summary.tsx` |
| 14 | Activity | The same small problem on three rows with a raw error | One row with a count and a plain sentence | `components/work.row.tsx:31,75` |
| 15 | Tasks | The board starts at 800 px down | Insights closed by default (remembers his choice) | to trace |
| 16 | Work overview | No sorting, words run together, cut off on a phone | The shared table | `components/work.overview.page.tsx:66-70` |
| 17 | Tools | 112 rows on one page | Groups closed by default, with counts; search opens them | to trace |
| 18 | Add remote | Focus stays on the button | Focus the address field | `components/remote.add.wizard.tsx:55` |
| 19 | Empty pages | The same add button twice | One primary action | `components/remotes.empty.tsx:14` and others |
| 20 | Usage | "$0,000012" | "<$0,01" | `lib/format.ts:57` |
| 21 | Several | "Batal" and "Tidak jadi"; "Agen" and "Agent" | "Tidak jadi" (already used 32 times) and "Agent" everywhere | words tables |
| 22 | Browser tab | "3 need you" in an Indonesian app | His language, also before the page has loaded | `lib/tab.status.ts:28` |
| 23 | `docs/ux.md` | Says all UI text is English | Corrected with this plan | `docs/ux.md:3,190` |

Not audited yet: Brain, session detail, the task drawer and create form, "⋯" menus, toasts, error states, form errors after sending, arrow keys in tabs. The testers of the tasks below look at those on their own pages.

## Tasks (no two share a file)

- **A. Shared parts, Settings, Budget.** First, because the others use its parts: Switch, FilterChips, SearchField, the sort menu (`choice.menu.tsx`), popover focus. Then findings 3, 10, 11 and 7 (Claude Code, Protection).
- **B. Machine, Remotes, Work overview, Inbox.** 1, 13 and 19 (Remotes), 16, 18.
- **C. Agents, Managers, Divisions, Roles, Hire, Tools, Bot faces.** 2, 7 (Agents), 8, 17, 19 (Divisions), 21.
- **D. Usage, Memory, Projects, Sessions.** 12, 20.
- **E. Activity, Tasks, Reminders, Notes, tab title.** 4, 5, 9, 13 (Notes), 14, 15, 22.

Each task also translates its own pages (6). Hand-written copies of a shared part elsewhere move over when their file is touched, not in one sweep.

A group is done when its pages were looked at on a real screen at 390 and 1440 px, light and dark, in Indonesian.

What the owner must do: nothing.
