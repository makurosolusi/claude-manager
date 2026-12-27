# Activity marks: see at a glance what a robot is doing (T-1196)

Owner, 24 Dec 2026: the icons are too passive; working, waiting and other activity look alike, "only a circle that blinks or a
circle that turns", which confuses. And the plain "Working…" text between two steps needs a better, easily recognised look.

Cause: nearly every state is drawn with the same ring, pulse or spinner; only the colour or speed differs.

## Rule
**One picture per activity, the same everywhere; the movement belongs to the picture. No rings, pings or spinners for what a
manager, helper or chat is doing.** (Spinners stay for buttons and loading: saving, downloading, opening.)

| Act | When | Picture and movement | Tone | en / id |
|---|---|---|---|---|
| `think` | the model works, no step runs | three dots hopping one after another | info | Thinking / Berpikir |
| `write` | Edit, Write, MultiEdit, NotebookEdit | pencil sliding along a line | info | Editing files / Mengubah file |
| `run` | Bash and other commands, any unknown tool | `>_`, the cursor blinks (never below 25 % opacity) | info | Running a command / Menjalankan perintah |
| `look` | Read, Grep, Glob, LS | magnifier wandering | info | Reading / Membaca |
| `web` | WebSearch, WebFetch, browser tools | globe, its meridian sweeping | info | On the web / Membuka web |
| `helpers` | manager waits for its helpers | hourglass that turns over now and then | neutral | Waiting for 2 helpers / Menunggu 2 pembantu |
| `you` | permission, question, plan: it waits for the owner | bell swinging | warning | Waiting for you / Menunggu Anda |
| `failed` | stopped by an error | `!`, still | danger | existing words |
| `done` | ended well (only where shown today) | check, still | success | existing words |
| `paused` | paused, stopped by him | two bars, still; face dimmed | neutral | existing words |
| `asleep` | idle, offline, sleeping | Z, still; face dimmed (only where idle is shown today) | neutral | existing words |

Existing words stay where a page has them; use one source for new ones (`words({en},{id})`).

## Three forms, one component family
- **Badge on a face** (`ActFace` wraps any face): rounded square, lower right corner, about 46 % of the face, at least 13 px, a
  2 px gap in the page colour, solid tone background with the picture in the page colour. Robot eyes glide side to side while the
  act is one of the working five. Never a ring. Must not be cut off by an `overflow-hidden` parent or cover a name.
- **Mark beside words** (`ActMark`, 14 px, 12 px in small rows): the picture alone in the tone colour. `role="img"` with a name
  when it stands alone, else `aria-hidden`.
- **Now line** (`NowLine`, replaces "Working…"): 24 px chip (soft tone background, picture in the tone colour), **what it does** in
  bold, then the detail in muted text (what is waited for, the helpers' names), then the time this
  activity has lasted, ticking, from 3 s on. One line; the detail is what gets cut, never the time.

## The now line in a chat
Stays in one place at the end of the reply for as long as the turn runs, so it never jumps or leaves a moment that looks dead.
Hidden only while answer text is streaming (the text and its caret show the work). First match wins:
1. a permission, question or plan of this chat is open → `you`, what it waits for
2. a step runs → its act and time, no detail (the step's row right above says what), except a question or plan
3. no step runs, helpers work → `helpers`, count and names
4. else → `think`; detail "preparing the next step" / "menyiapkan langkah berikutnya" once a step was made
The running step's own row keeps its words and time and shows the same picture instead of the spinner.
Not a live region that speaks every change: screen readers get the state once, the time is `aria-hidden`.

## Motion
CSS only, `transform` and `opacity` only, slow (1 to 3 s), one element per picture. `prefers-reduced-motion`: everything still, every
picture still readable (that is why shape and tone carry the meaning, not movement). No library.

## Sample
`/tmp/claude/acts/gen2.ts` holds the judged paths and keyframes (office iMac, scratch); port them. Sizes checked: 40, 32, 22 and 14 px,
dark and light.

## Files
1. **Base + chat:** new `src/web/components/act.mark.tsx` (ActMark, ActFace, NowLine), `src/web/act.css` (imported in `index.css`),
   `src/web/lib/act.ts` (Act, words, mapping from tool / Mood / Mark / BotState / Presence); `workspace.speaker.tsx`,
   `workspace.team.tsx` `Face`, `workspace.chat.tsx`, `manager.chat.tool.tsx`, `manager.chat.list.tsx`.
2. **Rest of the workspace:** `workspace.projects.mark.tsx` and what draws it, `workspace.dock.now.tsx`, worker chips, hero, journey,
   plan, tray, rail, switcher.
3. **Other pages:** `live.dot.tsx` callers, `status.pill.tsx`, `status.badge.tsx`, `face.stack.tsx`, `managers.*`, `agent.card.tsx`,
   `division.member.tsx`, `manager.team.tsx`, `project.card.tsx`, `session.row.tsx`, `presence.*`.

# Round 2: every part has its picture, and it moves while it works (T-1914)

Owner, 27 Dec 2026: some components have an icon and are recognised at once; others have none and are not. Give each a fitting icon,
and a fitting movement while it is used or working, for every component.

Cause: `toolIcon` and `actOfTool` know about 14 tools. All others (TaskUpdate, SendMessage, every claude-manager tool) get the wrench or
the plug, their raw name as text, and the moving `>_` of a command. The line "6 work steps" has no icon at all.

## Rule
1. **Still = what it is, moving = it is busy now.** The same place on the row: the row's own icon turns into the moving picture while it
   works and back into the still icon when it ends. Never a second sign next to it, and nothing moves that is not working.
2. A line that sums up several things shows the icons of the kinds in it (at most 3, the most frequent first, no repeats).
3. No raw tool names on screen for tools claude-manager knows.
4. Motion rules of round 1 hold: CSS only, transform/opacity, 1 to 3 s, still under `prefers-reduced-motion`.

## New acts
| Act | Tone | Picture and movement | en / id |
|---|---|---|---|
| `plan` | info | checklist of two lines; the tick of each hops in turn | Updating the tasks / Memperbarui tugas |
| `send` | info | paper plane gliding up right and back | Sending a message / Mengirim pesan |
| `brain` | info | brain, breathing (scale 1 to 1.12) | Checking its notes / Membuka catatan |
| `speak` | info | three sound bars growing in turn | Speaking / Berbicara |
| `tool` | info | wrench rocking | Using a tool / Memakai alat |

## Tools: still icon, act, words of the finished row
`cm:` stands for `mcp__cm__`; a name ending in `*` is a prefix; first match wins. Icons are lucide names.

| Tool | Icon | Act | en / id |
|---|---|---|---|
| TaskCreate | ListPlus | plan | Added a task: `<subject>` / Menambah tugas: … |
| TaskUpdate | ListChecks | plan | status completed: Finished a task / Menyelesaikan tugas; else Updated a task / Memperbarui tugas |
| TaskGet, TaskList, TodoRead | ListTodo | plan | Looked at the tasks / Melihat daftar tugas |
| TaskStop | CircleStop | tool | Stopped a helper / Menghentikan helper |
| SendMessage | Send | send | Sent a message: `<summary>` / Mengirim pesan: … |
| Skill | Sparkles | tool | Used the skill `<skill>` / Memakai skill … |
| ToolSearch | Search | look | Looked for a tool / Mencari alat |
| BashOutput, KillShell | SquareTerminal, CircleStop | run | (words exist) |
| cm:brain_*, cm:chat_recall | Brain, History | brain | (brain words exist); Looked back in the chat / Mencari di obrolan lama |
| cm:telegram_* | Send | send | Sent to Telegram / Mengirim ke Telegram |
| cm:peer_* | MessagesSquare | send | Talked with another manager / Berbicara dengan manager lain |
| cm:central_report, cm:node_report, cm:feedback_send | Send | send | Sent a report / Mengirim laporan |
| cm:browser_* | Globe | web | Used the browser / Memakai browser |
| cm:terminal_* | SquareTerminal | run | Used a terminal / Memakai terminal |
| cm:request_policy_change, cm:*grant*, cm:record_decision | ShieldCheck | tool | Handled a permission / Mengurus izin |
| cm:request*, cm:tasks_close | ClipboardList | plan | Sorted the requests / Merapikan permintaan |
| cm:owner_question | CircleHelp | send | Filed a question for you / Mencatat pertanyaan untuk Anda |
| cm:remind_* | BellRing | plan | Handled reminders / Mengurus pengingat |
| cm:job_* | Timer | plan | Handled a schedule / Mengurus jadwal |
| cm:speak, cm:voice_* | Volume2 | speak | Spoke / Berbicara |
| cm:proof_share | Image | send | Showed you a picture / Menunjukkan gambar |
| cm:list_workers, cm:status | Bot | look | Looked at the helpers / Memeriksa helper |
| cm:app_read, cm:usage, cm:guide | LayoutDashboard, Coins, BookOpen | look | Looked in the app / Melihat data aplikasi |
| cm:app_change, cm:sleep | SlidersHorizontal, Moon | tool | Changed a setting / Mengubah pengaturan |
| cm:open_link | Link | look | Looked up a link / Mencari tautan |
| other `mcp__*` | Plug | web for a browser server, else tool | as today |
| anything else | Wrench | tool | as today |

## Steps
1. Chat rows and the mapping (this table). 2. A sweep of all other pages for parts without an icon or with a bare spinner; its list and
decisions are added below. 3. Those parts, by area.


## Step 2: the sweep, decided
All paths are under `src/web/components/` unless they start with `pages/`. Icons are lucide names; use an existing map (`icon.map.ts`) where
it has the thing. A heading's icon is `aria-hidden`, `size-3.5` (`size-4` beside a `text-sm` title), `shrink-0 text-muted-foreground`, stands
before the title with `gap-1.5`, and adds no height. It never repeats: a page header, or a list row that shows the same thing, keeps its own.

**One meaning, one icon.** Reminders `BellRing`, never `Bell`. A scheduled job `Timer`; `CalendarClock` only for the Reminders + Schedule
card. What waits for him `CircleHelp` as a card (`BellRing` is a reminder). His requests `ClipboardList` (`MessageSquare` is the chat). What
runs now `Activity`. History `History`. People `Users`, one person `UserRound`, a manager or helper `Bot`. Money `Coins`. Danger `OctagonX`,
a warning `TriangleAlert`.

**Movement.** Something at work shows `ActMark` in the place of its icon: writing, saving, transcribing `write`; checking, searching, loading
a list `look`; opening a page or connecting to one `web`; sending, uploading `send`; a command, a terminal, a scan of the disk `run`;
installing, updating, repairing `tool`; speaking and being recorded `speak` (recorded in the danger tone); a model at work `think`.
No bare `LoaderCircle`, no lone pulsing dot. A page's skeletons stay. A dot stays only where its colour is the identity (a request, a person
online) or it means "new".

### A. Overview and workspace
| File | Part: icon |
|---|---|
| workspace.dock.cards, .tile, dock.expand | `ICONS` moves to workspace.dock.icons.ts; open cards and the enlarged card keep their icon after the arrow. needs `CircleHelp`, requests `ClipboardList`, work `ListChecks`. The grip of a closed small card always shows (muted, stronger on hover); "⋯" stays on hover |
| workspace.dock.coming | Reminders `BellRing`, Schedules `Timer`; a running job `ActMark` in the place of `Timer` |
| workspace.dock.browser | an open browser at work `ActMark web`, waiting `CircleHelp`, else `Globe` |
| workspace.dock.since | summarising `ActMark write` |
| work.board | Now `Activity`, Tasks `ListTodo`, Debt `TriangleAlert`, Last `History` |
| workspace.board, .rail.latest, .archived | `LayoutGrid`, `History`, `Archive` |
| workspace.rail.auth | `KeyRound`, in the tone of the state |
| workspace.panel.tabbar, .shell, .preview | terminal at work `ActMark run`; dev server `Server` in its tone |
| workspace.worker.panel | Helpers `Bot`, Brief `FileText`, Steps `ListChecks`, Final `Check` |
| workspace.float.shell | the icon of what opened it (an `icon` prop) |
| workspace.header.more | reminders `BellRing` |
| chat.quiet.note, chat.peer, proof.section, workspace.queue | `NotebookPen`, `MessagesSquare`, `ClipboardCheck`, `Clock` |
| chat.system.cards | tidying the context: `ActMark think` in the place of `Shrink`, then `Shrink` |
| workspace.attach.chips | uploading: `ActMark send` in the place of the file icon |
| tool.kinds.ts | `approve` `ShieldCheck` tool "Asked for your OK / Meminta persetujuan"; `show_owner` `Image` send as proof_share; `drive_dashboard` `LayoutDashboard` tool "Used the dashboard / Memakai dashboard"; `manager_switch_division` `Network` tool "Switched division / Pindah divisi"; `central_delegate` `Send` send "Handed work over / Menyerahkan pekerjaan"; `central_overview` `LayoutDashboard` look "Looked at all projects / Melihat semua proyek" |

### B. Sound, recording and things that take a while
| File | Part |
|---|---|
| mic.button | recording: `ActMark speak` in the danger tone before the time (the label says it stops); transcribing `write` |
| recording.pill, .start, notes.list | the red dot becomes `ActMark speak` in the danger tone; paused: `Pause` |
| recording.panel, recording.text, speech.*, voice.* | writing `write`; speaking `speak`; connecting `web`; checking `look` |
| browser.record | recording: `ActMark speak`'s place is taken by `Video` with `motion-safe:animate-pulse` |
| browser.start, .addressbar | `web` |
| browser.history.list | running `ActMark web`; done `CircleCheck`; failed `CircleAlert`; stopped `CircleSlash` |
| update.card, claude.version.card, market.actions | updating `tool`; checking `look` |
| devices.pair, peers.invite | connecting `web`; waiting for the other side `Clock`, pulsing |
| command.palette.body, memory.search | `look` |
| bgshell.drawer, manager.terminal.view | `run` |
| shell.system | `Server` / `ServerOff` in the tone of the state |
| agent.form, workspace.editor, .signin, .changes, .active, .recents, .states, machine.disk, manager.session.*, market.*.tab, settings.models, files.tree.cells, timeline.view | the bare spinner becomes the fitting `ActMark` |
| ui/button.tsx | new `busy?: Act \| false`: shows that `ActMark` in the button's own colour in the place of its icon (or before its words), sets `aria-busy` and `disabled` |

### C. Pages built on `Panel`
`Panel` (panel.tsx), `PanelSection` (panel.section.tsx) and the budget `Panel` get `icon?: LucideIcon`; every caller passes one.
| Page | Icons |
|---|---|
| agent | Warnings `TriangleAlert`, Model & effort `Cpu`, Tools `Wrench`, Files `FileText`, Whose agent `UserRound`, Usage `Coins`, Set by hand `Lock`, System prompt `ScrollText`, Source `FolderOpen`, Danger `OctagonX`, Track record `Activity`, Learned `Brain`, Used by `Users`, Job `Timer`, Hand me `Check`, Don't hand me `Ban`, About `CircleHelp`, Divisions `Network` |
| analytics | Cost per day `Coins`, Top projects `FolderGit2`, Top sessions `MessagesSquare`, By tier `SlidersHorizontal`, Speech `Volume2`, Spend by team `Network`, Worth doing `Sparkles` |
| browser, budget | Profiles `UserRound`, Pick up `RotateCcw`, Worth doing `Sparkles`; Routing `Workflow`, Limits `Gauge`, Go on by itself `RotateCcw` |
| division | Team `Users`, Running managers `Bot`, Decisions `ShieldCheck`, General `Settings`, Look `Smile`, Approved scope `Shield`, Danger `OctagonX`, Projects `FolderGit2` |
| machine | Storage `DatabaseZap`, Disk `HardDrive`, Memory `Cpu`, Pictures `Image`, Worth doing `Sparkles`, processes `Activity` |
| policy, logs | Protection `Shield`, How Claude works `Sparkles`, May grant `ShieldCheck`, Temporary `Timer`, Sleep `Moon` (out of the action slot), Set by hand `Lock`, load failed `TriangleAlert`; What happened `ScrollText`, Manager decisions `ShieldCheck` |
| task | Work `Activity`, Evidence `ClipboardCheck`, Subtasks `ListTodo`, History `History` |
| others (session, job, service, telegram, reminders) | the fitting one by the rule above |

### D. Headings of their own, and rows with only a dot
| File | Icons |
|---|---|
| needs.row, needs.peek, needs.list | the kind of the item: permission `ShieldCheck`, question `CircleHelp`, plan `ClipboardCheck`, sign-in `KeyRound`, problem `TriangleAlert`, else `CircleHelp`; in the tone the dot had, with the dot's spoken label |
| managers.list | the dot becomes `ActMark` of the row's state (`act.ts`), same tone and spoken label; not checked: the dot |
| managers.summary, .sections, .others | `Radio`, `Activity`, `Bot` |
| remote.card | `Server`, `TriangleAlert`, `ServerOff` in the tone of its health |
| pages/telegram.page, pages/market.page | `Send` / `WifiOff`; `TriangleAlert` |
| project.detail.sections | per day `Coins`, models `Boxes`, sessions `MessagesSquare`, people `Users`, memory `Brain`, jobs `Timer` |
| session.side.panel, .sections | tiles by `KPI_ICON`; Tokens `Layers`, Models `Boxes`, Agents `Bot`, Timeline `Clock` |
| tasks.panel, .attention, .board | `ListTodo`, `Users`, the status icon of each column |
| reminder.list | Overdue `TriangleAlert`, upcoming `Clock`, done `Check` |
| job.runs, jobs.float.list, job.row | run ok `CircleCheck`, failed `CircleAlert`, running `ActMark run`; the row `Timer` |
| settings.sections, .messages, .generic | the section's icon of settings.nav; groups without one stay |
| brain.*, memory.* | note section `NotebookPen`, global `Globe`, Suggested `Sparkles`, digest `ScrollText`, History `History`, Learning `Brain` |
| central.* | Today `Sun`, Projects `FolderGit2`, News `Radio`, Handed over `Send`; today's dots by kind |
| claude.* | groups `SlidersHorizontal`, marketplaces `Store`, History `History`, Backups `HardDrive`, Outline `ListTodo`, unsaved `PenLine` |
| inbox.*, peers.* | groups `Users` / `Mail`, one person `UserRound`, Hidden from `Lock`, Managers `Bot`, Invites `Mail` |
| market.detail, .pack.detail | Purpose `Compass`, Persona `UserRound`, Skills `Sparkles`, Code `Code`, Tools `Wrench`, Downloads `Download`, Rules `ScrollText`, Agents `Bot` |
| tools.list, .detail; whatsnew.release; requests.screen; agent.peek, division.peek | Purpose `Compass`, Can do `Wrench`, Used by `Users`, Recent `History`; Highlights `Sparkles`; `ClipboardList`; Good for `Check`, Teams `Network`, Team `Users`, Default for `FolderGit2` |

Left alone: day separators, topic dividers, text-only menus and choices, dialog titles, "new" dots.

## Step 3: who does what
A, B, C and D at the same time, each only in its own files. Then E: every button that swaps its words while it works ("Saving…") uses
`Button busy` of B.
