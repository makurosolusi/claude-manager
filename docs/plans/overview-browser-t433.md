STATUS: DONE: Designed T-431 (Overview widgets) and T-433 (Browser widget that shows every browser) as a 3-phase plan.

Recommendation: most of this already exists. Build three things: a widget show/hide list, a process-scan detector for browsers that skip `claude-manager browser`, and a dock widget that reuses `BrowserTile`'s parts. Keep the existing steering in the hook, because it already denies ad-hoc browsers.

**Details**

**1. What exists and what's missing**
- Already done:
  - Steering: `agent-browser`, Playwright, Chrome with a debug port and the Playwright MCP are denied, with the command to use instead (src/policy/browser.outofband.ts:118-124). This applies to workers too (`rowOf`, :107).
  - Not covered by the hook: Playwright *test* runs are allowed and invisible (:79). Scripts on disk are not read (:10).
- Limits exist:
  - At most N browsers, from memory (src/browser/browser.session.ts:26). On 8 GB that is 5.
  - Idle browsers close after 15 min (src/browser/browser.reap.ts:12,32).
  - Stop works only by exact id, or by the recorded pid plus a command-line check (src/browser/browser.close.ts:34-42).
- Live data: one WebSocket `/api/managers/ws`. `bevent` sends the session list each second (src/server/browser.control.hub.ts:21,152). `bframe` sends thumbs at 1 fps (src/web/lib/use.browser.feed.ts:12). No SSE.
- Card content exists in src/web/components/browser.tile.tsx:47-99: thumb, title, driver, task, last step, elapsed, Take over, End.
- Details exist on the Browser page: steps, tabs, downloads, error badges, record and the history filmstrip. Pop-out link: src/web/lib/workspace.browser.ts:66.
- Sidebar badge exists (src/web/lib/nav.live.ts:23).
- Dock order is saved (src/web/lib/workspace.dock.order.ts:7). Card ids: src/web/lib/workspace.layout.ts:24.
- Missing:
  - An "Overview" title (the aside is labelled "Team and status", src/web/components/workspace.dock.tsx:97).
  - Hiding a widget.
  - A Browser widget.
  - Detecting browsers we did not start.
  - A sound for a new browser (sound events: src/sounds/sounds.types.ts:2).
- Bug the plan must fix: any viewer, thumb included, refreshes `lastBeat` (browser.control.hub.ts:167). A dock showing every thumb would stop idle-close forever.

**2. Hidden browsers: options and choice**
- A. Hook only: deny more forms. It can't see scripts on disk, test runs, or agents without hooks. Rejected as the only way.
- B. Scan agent-browser's session folder: covers only agent-browser.
- C. **Chosen: hook stays as is, plus a process scan every 5 s in the server.**
  - Reuse `listPsRows` (src/machine/process.scan.ts:111).
  - A hit is a root browser process (no `--type=`) carrying `--remote-debugging-port|pipe`, `-juggler` or `--inspector-pipe`, that is not ours.
  - "Ours" means a descendant of a recorded `daemonPid`, or a profile under `browserDir()`.
  - Who started it:
    - Walk the parent processes up to a `claude` pid, then map it to a manager pid (src/host/manager.record.ts:48; how the server reads that is not verified).
    - The worker type (tester, reviewer) comes from a small note the hook writes for allowed test runs: session, agent type, cwd and time. The hook uses `node:fs` only.
    - No `claude` ancestor means "Unknown starter".
  - Each hit is saved as `browser/seen/b-seen-N.json`. It is kept out of `sessions/`, so `reap` never runs `agent-browser close` on it.
  - Stop: SIGTERM to the recorded pid, only if its command line and start time (`processStartOf`, src/system/proc.info.ts:79) still match.
  - Thumbnail and URL: only when a debugging port is known (flag or `DevToolsActivePort`), via `/json/list` plus a CDP screenshot. Pipe-only Playwright gets no picture.

**3. Flow**
CLI/agent → session file → hub scan (1 s); detector (5 s) → seen files → the hub merges both into `bevent` → widget and sidebar. A subscribe to a `b-seen-*` id goes to the seen-thumb module, not `readSession` (src/server/browser.broker.ts:85). Sound: the hub compares ids it has seen against new ones (no sound for the startup list, none for owner-started browsers) and plays the `browser_open` event on the server machine, unless the owner is asleep.

**4. UI**
- Header row reads "Overview". A **Customize widgets** button opens a list with a checkbox, Up and Down, and Reset to default. "Reset order" (workspace.dock.tsx:76) moves into it.
- **Browser widget**:
  - Title "Browser" with a count pill; amber "6 open · limit 5" when over the limit.
  - Each row: a 96×54 live thumb (only while the widget is open and on screen), title and place, the driver's animal and call name · project · device, the task, "Last: Clicked 'Sign in' · 4s ago", and elapsed time.
  - A "Detected" chip with a tooltip, plus Watch / Take over / Stop.
  - Watch opens the existing pop-out stage. Take over is disabled for detected browsers. Stop asks inline.
- States:
  - Loading: two grey rows.
  - Empty: "No browsers open. When an agent opens one, it shows here."
  - Socket down: "Reconnecting…" with dimmed rows.
  - Scan failed: an amber line with the error.
  - Narrow screen or drawer: the thumb sits above the text, 44 px tap targets, Customize opens as a full-width sheet.
- Expanding the widget shows the `BrowserGrid`. History marks detected browsers as "Detected browser".

**5. Phases** (each check: `bun test <files>` and `bunx tsc --noEmit`)
- **P1 Overview (T-431)**
  - T1: src/web/lib/workspace.dock.order.ts (`readHidden`/`writeHidden`, key `cm-workspace-dock-hidden`) and src/web/lib/workspace.dock.reorder.ts (`toggleShown`; reset clears both). Test: new test/web.dock.widgets.test.ts.
  - T2 (after T1): new src/web/components/workspace.dock.customize.tsx, plus src/web/components/workspace.dock.tsx, src/web/components/workspace.dock.cards.tsx (:40, "widget") and src/web/components/workspace.active.tsx:233. Test: test/web.workspace.dock.test.tsx.
- **P2 Detection**
  - T3: new src/browser/browser.seen.ts and src/browser/browser.paths.ts (`seenDir`). Test: new test/browser.seen.test.ts (fake ps rows, attribution, stop safety).
  - T4: new src/browser/browser.seen.note.ts and src/commands/hook.command.ts:103. Tests: test/hook.command.test.ts:153 (import-graph guard), test/hook.browser.test.ts.
  - T5 (after T3):
    - new src/server/browser.seen.hub.ts;
    - src/server/browser.control.hub.ts: merge seen browsers into `bevent`; only stage viewers refresh `lastBeat`;
    - src/server/browser.broker.ts, src/server/browser.api.ts;
    - src/browser/browser.session.ts: the cap counts seen browsers.
    - Tests: test/browser.broker.test.ts, test/browser.reap.test.ts, new test/browser.seen.hub.test.ts.
- **P3 Widget and sound**
  - T6: new src/web/components/workspace.dock.browser.tsx, plus src/web/lib/workspace.layout.ts (`browser` after `running`), src/web/components/workspace.dock.tsx and src/web/components/dock.expanded.body.tsx. Test: new test/web.dock.browser.test.tsx.
  - T7: src/sounds/sounds.types.ts, src/sounds/sounds.config.ts:15, src/sounds/sounds.default.ts, src/web/lib/sounds.api.ts:6,20, new src/server/browser.chime.ts. The call from the hub goes in T5's merged list. Tests: test/sounds.test.ts, new test/browser.chime.test.ts.
  - T8: src/web/lib/browser.labels.ts, src/web/components/browser.history.list.tsx, docs/browser.md, docs for the workspace. Test: test/browser.history.web.test.tsx.

**Where this meets messages-t429**
- Its T9 edits workspace.layout.ts:24, workspace.dock.tsx:40 and :66-72, and dock.expanded.body.tsx:18-24.
- Its T6 edits sounds.types.ts and adds `sleepingNow` to policy.sleep.ts.
- Rule: our P1 lands before its T9, and T9 rebases by adding ids. T7 reuses `sleepingNow`; if T6 has not landed yet, T7 adds `sleepingNow` with the same signature. Nothing else is shared.

**Risks**
- Owner-started automation (a terminal script) shows as "Unknown starter". It is never closed automatically, it makes no sound, and it only gets a Stop button.
- A detached agent-browser daemon has no parent chain, so it shows as Unknown.
- A new sound event must stay out of the Claude sound-hook install (not verified).
- Live thumbs cost CPU, so they run only while on screen, at 1 fps.
- The CDP or `DevToolsActivePort` route is not verified against agent-browser 0.45.
- Rollback: revert each phase. All new files and keys are optional, and old data still reads.

**Questions for the owner**
1. Should a detected browser with no agent behind it (likely your own script) be shown? Default: yes, labelled Unknown, never closed automatically.
2. Should detected browsers count toward the limit of 5? Default: yes. A new agent open is refused with the list, and running ones are never killed.

Backlog: browser.control.hub.ts:167 lets thumb viewers block the idle close today (fixed in T5).