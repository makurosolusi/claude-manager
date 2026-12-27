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

## Step 2, decided
Paths are under `src/web/components/` unless they start with `pages/`. "Name" means `ProjectName` / `DeviceName`.

### A. The other widget cards
| File | Marks |
|---|---|
| workspace.dock.cards | `NothingNow` and `StaleNote` take the picture themselves (`Inbox`, `TriangleAlert`), so every card has it; "Not checked yet" `CircleHelp`; a card's error line `TriangleAlert` |
| workspace.dock.tile and every `…Meta` | the closed card's fact shows a mark before each state it counts: "2 working" `ActMark think`, "1 waits for you" `you`, "1 failed" `failed`, due / overdue `Clock` / `TriangleAlert`. One plain fact ("Nothing new") keeps none: the card's icon is there |
| work, work.row, requests, requests.paged, requests.day | "queued" the task icon of that status, no match `SearchX`, a loading line `ActMark look`; a day's counts: done `CircleCheck`, running `ActMark think`, to check `ClipboardCheck`, talks `MessagesSquare`; "Earlier" `History` |
| notes, note rows | recording length `Mic`; who wrote it: `UserRound` for him, `Bot` for a manager |
| telegram | could not load `TriangleAlert`, host off `WifiOff`, nothing yet `Inbox`, not sent `TriangleAlert` |
| smart.row, progress, since, elsewhere, images | project: Name; a due time `Clock`; "N of M tasks" `ListTodo`; cost `Coins`; "Last time you were away" and its span `Clock`; written by Claude `Sparkles`; waits `you`, helpers `Bot`, working `ActMark` |
| now | clash `TriangleAlert`, slow `Timer`, waits for you `ActMark you` when no face says it |
| session | model `Cpu`, memory left `Brain`, cost `Coins`, as of `Clock` |
| team, workspace.team | state badge: the state's `ActMark`; job `Timer`, last task `ListTodo`, model `Cpu`, spend `Coins`, free `Bot` |
| coming | due `Clock`, late `TriangleAlert`, countdown `Timer`, last run `CircleCheck` / `CircleAlert` |
| browser, browser.stop | not up to date and errors `TriangleAlert`; last step `History`; a program without a name `Globe` |
| learning, rules, saver, suggestion, headline, customize, question, video.widget, shell.chip, shell.ended | learned `Brain`; rules `BookOpen`; saver `Coins`, its cause `CircleHelp`; suggestion `Sparkles`; hidden `EyeOff`, shown `Eye`, empty now `Inbox`; no sound `VolumeX`; done `CircleCheck`; time left `Timer` |

Not: menus, a link that already ends in an arrow.

### B. The workspace around the cards
| File | Marks |
|---|---|
| workspace.hero, .team.switcher | free: act `idle`; not checked `CircleHelp`; spent `Coins`; model `Cpu` |
| workspace.tray, .header.more, .composer.menu, voice.button | the bare dot becomes the picture of its state (waits `you`, done `done`, warning `TriangleAlert`, danger `OctagonX`), same tone and spoken label; a dot laid over a corner of a button stays a dot |
| workspace.projects.row, .header, .mark | a project or worktree folder in a chat's second line: `FolderGit2` / `GitBranch`; uncommitted `GitBranch` |
| workspace.frame, .active.*, .phone | the project beside a chat's title: Name |
| workspace.mention.menu, .chips | device and project headings: Name |
| workspace.journey, .delegation, .worker.tree, .worker.panel, .shell | the badge gets the state's `ActMark` |
| approval.parts, chat.system, chat.tool.group, sources.chip, pointing.chip | asks for permission `ShieldCheck`; kind of note by its kind; one failed `CircleAlert`; a website `Globe` |
| message.popup, people.*, presence.* | device: Name; presence by the acts |

### C. The other pages, and the badge that can't forget
`ToneBadge` gets a required `icon: LucideIcon | null` (or `lead`); the type check then lists every caller. Pictures by the table; also:
| File | Marks |
|---|---|
| tasks.*, task.body, work.row, work.overview, work.card.debt | the task icon of the status; priority `ArrowUp` / `ArrowDown`; project Name; assignee `Bot`; machine `Laptop` |
| session.row `ProjectTag`, .side.panel, .summary, live.page, timeline.view | `ProjectTag` draws the folder itself; an ended session `CircleCheck` in place of the ring; branch `GitBranch`; source `Radio` |
| model.badge, division.member, agents.page | the model family's own icon in the family's colour in place of its dot |
| managers.*, manager.team, division.*, agent.*, agents.* | state by `ActMark`; default `Star`; edited by you `Pencil`; new version `Download`; source gone `Unplug`; not installed `TriangleAlert`; running `Activity` |
| inbox.*, peers.* | state of a conversation by its kind; device and project: Name; feedback state by the task icons |
| central.*, job.*, jobs.*, reminders.*, answers.log, notice.row, policy.* | outcome `CircleCheck` / `CircleAlert` / `Ban`; next run `Clock`, runs for `Timer`; new `Sparkles`; project Name |
| market.*, claude.*, speech.*, telegram.*, remote.*, machine.*, browser.*, settings.*, whatsnew.* | installed `Check`; update `Download`; high risk `TriangleAlert`; withdrawn `Ban`; archived `Archive`; recommended `ThumbsUp`; in use `Check`; price `Coins`; sees pictures `Image`; a connection's transport `Cable`; on / off / blocked `Check` / `CircleSlash` / `Ban` |

## Step 3: no bare dots (owner, 27 Dec, second picture)
"Instead of only a round coloured dot, use a coloured icon; also look for other parts that are easier to know by an icon." A dot tells
colour only, so he still has to read. **Rule 7: a coloured dot never stands for a thing or a state; its picture does, in the same colour.**
Dots that stay: an unread / news dot, a dot laid over the corner of a button or face, an unsaved-tab dot, the colour choices of a colour
picker, the key of a chart, the line dots of a timeline whose rows already have a face.

### A request's own picture
`src/web/lib/topic.icon.ts`: `topicIcon(name)` reads the request's short name (Indonesian or English) and gives the picture of what it is
about; `TopicTag` and `TopicOpen` draw it in the request's colour (`TOPIC_TEXT[hue]`) where the dot was. The colour still tells two requests
with the same picture apart, and the bar under the name keeps it. Whole words, lower case; the first group in the table that matches any word
wins (subject before form: "Gambar permintaan" is a picture, "Kartu pengingat" a reminder). Nothing matches: `ClipboardList`. No setting, nothing for him to choose.

| Words (id / en, with their usual forms) | Picture |
|---|---|
| rilis, pasang, pembaruan, versi / release, install, update | `Rocket` |
| jadwal / schedule | `CalendarClock` |
| pengingat / reminder | `BellRing` |
| video, rekam / record | `Clapperboard` |
| suara, bunyi, ucap / voice, sound | `AudioLines` |
| telegram | `Send` |
| browser, tiktok, situs / website | `Globe` |
| koneksi, client, terputus, jaringan / connection, network | `Cable` |
| kuota, biaya, token / quota, cost | `Coins` |
| ingatan, otak, brain / memory | `Brain` |
| terjemah, penerjemahan, bahasa, istilah / translate, language | `Languages` |
| animasi, gerak, halus / animation, motion | `Sparkles` |
| nama, wajah, kontak, people, orang, manager / name, face, contact | `UsersRound` |
| agen, agent, helper, prompt, central | `Bot` |
| ikon, penanda, tema, warna / icon, mark, theme, colour | `Shapes` |
| gambar, foto, bukti, screenshot / picture, image, proof | `Image` |
| garis waktu, jam / timeline, clock | `ChartGantt` |
| ide / idea | `Lightbulb` |
| catatan, readme, laporan, ringkasan, berkas, dokumen / note, report, summary, file, document | `FileText` |
| search, cari, saringan, sisir / find, filter | `Search` |
| bug, macet, hilang, salah, nyasar, ganda, dobel / stuck, lost, wrong, double, broken | `Bug` |
| cepat, tahan / fast, speed | `Gauge` |
| bersih, tutup, rapikan / clean, close, tidy | `BrushCleaning` or the nearest the installed lucide has |
| pengaturan / settings | `Settings` |
| machine, mesin, aplikasi / computer, app | `Laptop` |
| klik, tombol / click, button | `MousePointerClick` |
| obrolan, chat, balas, balasan, bahas, tanya, pesan, pertanyaan / reply, ask, message, discuss | `MessagesSquare` |
| kartu, widget, board, dashboard, halaman, panel, workspace, komponen / card, page | `LayoutDashboard` |

### The other dots
| Where | Picture |
|---|---|
| project groups (left list, its menus), "no group" | `Folders` in the group's colour, muted |
| tags on the board (card, column) | `Tag` in the tag's colour, muted for none |
| a project with a chat at hand (`ReadyDot`) | act `idle`, still, success tone: what "Idle" wears everywhere |
| a contact or a device online / offline | `Wifi` success / `WifiOff` muted |
| teams in the agents header and an agent's head | the team's own icon in the team's colour |
| model dots left (tiers, analytics) | `ModelMark` |
| "Needs you" as a heading, tab, tile or button, everywhere | `NEEDS_ICON` (`CircleHelp`), never a bell; the state "waits for you" keeps `ActMark you` |
| "not checked" (managers list; remote card) | `UNCHECKED_ICON` (`CircleDashed`), as "Needs you" is on the same page; `CircleHelp` |
| memory used by a chat | `Brain` in the level's colour |
| rerouted share / a scope that needs a look / edited / a risky tool | `Shuffle` / `TriangleAlert` / `Pencil` / `ShieldAlert` |
| voice status line, the engine's status, the owner's own browser | by tone `CircleCheck` / `TriangleAlert` / `OctagonX`; his browser `UserRound`, a login window `LogIn` |
| what happened to a request; the steps of a browser recording | by outcome, on the line where the dot was |
| a schedule's skipped run | `SkipForward` |
