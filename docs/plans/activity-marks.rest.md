# T-1914, the open rest of table D: two parts, every place named

The rules are in `docs/plans/activity-marks.brief.md`. One correction there: "no new frames around content" is repaired on main, so every
check must be green now. Icons: `lucide-react`, still, `aria-hidden`, `shrink-0 text-muted-foreground`; `size-3.5` beside `text-xs` and
`text-[11px]` titles, `size-4` beside `text-sm` and larger. The heading becomes `flex items-center gap-1.5` (keep its other classes; with
`items-baseline` give the icon `self-center`). The words, ids, `aria-label`s and row heights stay the same. All paths are under `src/web/`.

## Part 1: settings, brain, memory, Central, Claude settings, machine
| File | What to do |
|---|---|
| components/settings.generic.tsx `SettingGroup` | new optional prop `icon?: LucideIcon`, drawn before `title` in the h2; without it nothing changes |
| components/settings.sections.tsx | General: appearance `Palette`, language `Languages`, privacy `EyeOff`, about `Info`; Notifications: "Telegram" `Send`. The groups without a title stay |
| components/settings.sounds.tsx (2 places), voice.cues.tsx | `Volume2` |
| components/settings.notify.messages.tsx | `MessageSquare` |
| components/voice.speed.tsx, subtitle.setting.tsx, companion.setting.tsx, barge.in.setting.tsx, voice.status.tsx, leave.tab.setting.tsx | `Gauge`, `Captions`, `PictureInPicture2`, `Hand`, `ListChecks`, `LogOut` |
| components/voice.page.tsx "Spoken updates" | `Speech` |
| components/brain.global.tsx | `#brain-global` `Globe`, `#brain-suggested` `Sparkles`, `#brain-digest` `ScrollText` |
| components/brain.history.tsx | `History` |
| components/brain.sections.tsx, memory.sections.tsx | `NotebookPen` before each section name |
| components/memory.worktrees.tsx | `GitBranch` |
| components/memory.search.tsx | `NotebookPen` |
| pages/memory.page.tsx | "Global" `Globe`, `#memory-learning` `Brain`; the empty title stays |
| components/central.today.tsx | "Today" `Sun`. The round dot of each row, and of `TodayLine`, becomes an icon by `item.key` in the tone the dot had (`TONE_CLASSES[tone].text`, `size-3.5`, `mt-0.5` in the list): needs `CircleHelp`, budget `Coins`, due `Clock`, tasks `TriangleAlert`, since `CircleCheck`, calm `CircleCheck`, down `WifiOff`, unknown/unread/partial `TriangleAlert`; checking is `<ActMark act="look" />` |
| components/central.projects.tsx, central.news.tsx, central.handoffs.tsx | headings `FolderGit2`, `Radio`, `Send` |
| components/claude.connections.history.tsx, .backups.tsx | `History`, `HardDrive` |
| components/claude.marketplaces.tsx h3, claude.plugins.tsx h3 (one per marketplace) | `Store`; the h4 of claude.marketplaces stays |
| components/claude.md.editor.tsx h3, claude.md.outline.tsx, claude.md.card.tsx | `FileText`, `ListTree`; the dot of "Unsaved changes" becomes `PenLine` size-3 in the same colour |
| components/claude.settings.group.tsx (2 h3), claude.hooks.group.tsx h3 | `SlidersHorizontal`, `Webhook` |
| components/verdict.line.tsx | new optional prop `busy?: boolean`: the icon's place shows `<ActMark act="look" />` (size 28 for `card`, 14 for `line`) in the neutral tone |
| components/machine.head.tsx | `busy={v.level === "good" && !settled}` on `VerdictLine`; before each gauge's label: ram `MemoryStick`, cpu `Cpu`, disk `HardDrive` (`size-3.5`); "hardest" h3 `Activity` |
| components/machine.memory.tsx | the panel's icon `Cpu` becomes `MemoryStick` |
| components/agent.job.panel.tsx | the icon in the two h3: `Check` becomes `ThumbsUp`, `Ban` becomes `ThumbsDown`; the icons of the list items stay |

## Part 2: Inbox, People, market, tools, What's new, requests, peeks, Telegram
| File | What to do |
|---|---|
| components/inbox.list.tsx | `heading(text)` gets an icon: needs `CircleHelp`, recent `Clock`; `MessageHits` title `Search` |
| components/inbox.new.tsx | one icon per `g.label` of the groups: people `Users`, devices or computers `Monitor`, managers `Bot`, recent `Clock` (read `newTargets` for the real labels); `say.cannot` `Ban`; "New message" `PenLine` |
| components/inbox.people.tsx `Group` | new prop `icon`: just joined `Sparkles`, friends `Users`, my devices `Monitor`, this computer `Laptop` |
| components/peers.contact.detail.tsx `Section` | new prop `icon`: request `UserPlus`, messages `MessageSquare`, notifications `Bell`, managers `Bot`, danger `TriangleAlert` |
| components/peers.me.detail.tsx | name `UserRound`, hidden from `Lock`, managers `Bot` |
| components/peers.invite.list.tsx, peers.projects.tsx h4 | `Mail`, `FolderGit2` |
| components/peers.contact.card.tsx | the "not linked" ring becomes `Unlink` `size-3.5` in `text-tone-warning-fg`, same `role="img"` and `aria-label` |
| components/market.detail.tsx `Section` | new prop `icon`: Purpose `Compass`, Persona `UserRound`, Skills `Sparkles`, Downloads `Download`, Code `Code`, Tools `Wrench` |
| components/market.pack.detail.tsx | rules `ScrollText`, agents `Bot` |
| pages/market.page.tsx | the "needs attention" dot of the Installed tab becomes `TriangleAlert` `size-3.5` in `text-tone-warning-fg`; its `title` and `sr-only` text stay |
| components/tools.list.tsx `Section` | the group's icon before its title, by `section.id`; use a fitting one per id from `src/web/lib/tool.kinds.ts` if it has them, else pick (read `toolSections` for the ids); `undescribed` `CircleHelp` |
| components/tools.detail.tsx `Block` | new prop `icon`: Purpose `Compass`, Can do `Wrench`, May use `ShieldCheck`, Who used `Users`, Recent `History`; the small h4 stay |
| components/whatsnew.release.tsx | highlights `Sparkles`; per category by its key: new `Plus`, improved `ArrowUp`, fixed `Wrench`, security `ShieldCheck`, another key `Circle` (read `groupByCategory` for the real keys) |
| components/requests.screen.tsx, requests.details.tsx | h2 `ClipboardList`; asked `MessageSquare`, decisions `Gavel` |
| components/agent.peek.tsx | good for `ThumbsUp`, on teams `Network` |
| components/division.peek.tsx | team `Users`, default for `FolderGit2` |
| components/telegram.remotes.tsx | h3 "Remotes" `Server` |
| pages/telegram.page.tsx header | the LiveDot of the status line becomes `Radio` (`size-3.5`, success text colour, `motion-safe:animate-pulse`) while listening, else `WifiOff` in the tone it had |

Leave alone, in both parts: names of a chosen thing as a title (an agent, a pack, a file, a market), day titles, empty and welcome titles, "new"
and unread dots, `components/requests.smart.list.tsx`, `requests.words`, `requests.filter` and everything named `tasks.*`, `smart.*`,
`workspace.dock*` or `pager` (another coder is in them).

## Part 3 (step E): buttons that swap their words while they work
Every button below shows a word like "Saving…" while busy and nothing moves. Give it `busy={<the same condition> && "<act>"}`
(`ui/button.tsx`): it draws the moving mark before the words, hides the button's own icon meanwhile, and sets `disabled` and `aria-busy`.
Keep the words and the `disabled` condition as they are. When the condition compares an id (`busy === v.ts`), use exactly the condition
that swaps the words, so only that one button moves. A plain `<button>` that is not `Button`: put
`{busy && <ActMark act="…" className="text-current" />}` before its words. A condition that covers a hidden earlier reason (loading at the
start, `checking || busy`): only the state in which the words change.

| Act | Buttons (components/ unless said) |
|---|---|
| `write` (saving, creating, adding, making) | settings.feedback.server, settings.feedback (save), division.create, division.settings, preset.editor, speech.providers (2 "Saving…"), reminder.quick.add, reminder.sheet, remote.add.wizard (save), remote.forwards, remote.forward.stats, remote.edit.inline, tier.editor, workspace.folder.dialogs (create), notes.items (make), notes.decisions, voice.step.try, agent.form, recording.text, agent.division.dialog, job.form, workspace.tree.ops, workspace.composer (makeFile), files.info.panel (apply), pages/whatsnew.page (mark all) |
| `run` (starting, stopping, waking, continuing, working) | workspace.host.bar, managers.states, managers.others, managers.unified.cells, managers.new.dialog, main.agent.start, manager.session.outside, host.down.notice, division.start, policy.sleep.form, policy.sleep.status, sleep.strip, sleep.banner, workspace.silent, workspace.worker.panel, settings.bind.open, confirm.dialog |
| `look` (loading more, checking, searching, calculating) | telegram.steps, job.history, policy.decisions, reminder.history, activity.all, manager.chat.list, workspace.chat (load earlier), chat.log, work.panel, pages/jobs.page, pages/whatsnew.page (older), market.browse, claude.location, remote.card.detail, files.info.panel (calculate), market.publish.dialog (check), agent.hire.dialog |
| `web` (testing a connection, opening) | remote.add.wizard (test), settings.feedback (test), workspace.folder.dialogs (open), browser.record (open) |
| `send` (sending, publishing, uploading) | settings.feedback (send now), telegram.pair, requests.why, screenshot.toolbar, market.publish.dialog (publish) |
| `tool` (updating, installing, hiring, restoring, deleting, removing) | manager.session.health (updating), market.pack.hire.dialog, market.markets.tab (refresh), claude.plugins.row, notes.history, storage.clean.dialog, machine.cleanup.dialog, division.delete, voice.step.connect, chat.attachments.delete |

Later, with the parts that own these files now: settings.sounds, claude.md.card, claude.marketplaces, claude.plugins, inbox.people,
workspace.dock.requests, workspace.dock.notes. Left alone: a line of text that is no button, a list's "Loading…", recording.* marks.
