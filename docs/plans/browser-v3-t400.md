STATUS: DONE: Browser v3 is designed. Every bug traces to a code-level root cause, and the fix is a sequential 4-task plan.

**1. Why each bug happens**
- **Stale live URL.** The card shows `s.url` (src/web/components/browser.tile.tsx:77). That value is only written after an agent command (src/browser/browser.exec.ts:93) or the owner's navigate route. The thumbnail is the live stream. The stream's own url and tabs (src/server/browser.frames.ts:158-162) go only into `feed.state` (src/server/browser.upstream.ts:78-83) and never into the saved session. So owner clicks, redirects and JS navigation leave the URL stale. The page title is never stored.
- **"manager" instead of the call name.** The session's agent is `caller.managerAgent` (src/browser/browser.session.ts:86), which is the agent type, "manager" for Default. History rows carry no manager id, because src/browser/browser.audit.ts:68 drops it. The screens print that agent name: src/web/components/browser.history.list.tsx:33, src/web/components/browser.history.detail.tsx:21, and on Live src/web/lib/browser.view.ts:125.
- **"ok" pills.** Each session gets the result of its last step (src/browser/browser.history.ts:69-74), and browser.history.list.tsx:10,37 badges every session with it.
- **Raw 127.0.0.1.** `hostPath` keeps host and port (src/browser/browser.audit.ts:39-46), and the UI prints it as is (list.tsx:39, src/web/components/browser.steps.tsx:66).
- **"wait exit-1".** Only the exit code is saved (exec.ts:98, audit.ts:36). agent-browser's "Wait timed out after Nms" text ([issue #2993](https://github.com/vercel-labs/agent-browser/issues/2993)) is thrown away. Separately, each step records the page from *before* the command (exec.ts:45), so a goto step names the old page.

**2. Design**
- **Live card:** live thumbnail, page title and place, the driver's animal and call name with the project, the task, a state pill and elapsed time, the last step in plain words, and a problems chip. Actions: Take over, Record, Close.
- **History:** a session list grouped by day, next to a detail panel.
  - Each session shows an outcome: Completed, Failed, Stopped or Open now. The "ok" pill is gone.
  - Steps read as sentences, and a failure gets a callout.
  - Filters: Manager, Project, Outcome, dates.

**3. Desktop**
```
Live
+--------------------------+ +---------...
| [ live thumbnail ]       |
| Sign in - Acme           |  <- title
| local app :5895/login    |
| (parrot) parrot · shop   |  [Working 12m]
| "Check the login flow"   |
| Clicked 'Sign in' · 4s   |  1 page error
| [Take over][Record][...] |
History
[Manager v][Project v][All|Failed|Completed|Open now][dates]
TODAY                      | (parrot) parrot · shop  FAILED 3m20s
(parrot) parrot · shop     | x Waited for text 'Login' - timed out
 FAILED  local app :5895   |   after 25 s on local app :5895/login
 14:02 · 3m · 12 steps     | [filmstrip of page pictures]
(octopus) octopus · cm     | 14:02:01 Opened local app :5895
 COMPLETED example.com     | 14:02:09 Clicked 'Sign in'
                           | 14:02:34 x Waited for text 'Login' - timed out
```
**Phone:** the cards stack in one column. History shows the list first, then the picked session full-screen with a Back button. Filters fold into a "Filters (2)" sheet. Tap targets stay at the existing 44 px (`min-h-11`).

**4. Summary for the owner (Indonesian)**
- URL live diambil dari stream, jadi selalu cocok dengan gambar; judul halaman ikut tampil.
- Nama panggilan + hewan manager (parrot, octopus) menggantikan "manager".
- Pil "ok" diganti hasil: Selesai, Gagal, Dihentikan, Masih buka.
- 127.0.0.1:5895 tampil sebagai "local app :5895".
- "wait exit-1" jadi "Menunggu teks 'Login' — habis waktu 25 dtk".
- History: per sesi, per hari, filter manager/proyek/hasil.
- 4 tugas berurutan, data lama tetap terbaca.

**5. Plan (sequential, one worker)**
- **T1, server data.**
  - src/browser/browser.ledger.ts: add optional `by` (manager id), `to` (page after the step) and `arg` to each history row.
  - src/browser/browser.audit.ts: add `errorCode(code, err)` → `timeout`, `page-closed`, `not-found`, else `exit-N`.
  - src/browser/browser.exec.ts: pass `by`, `to` and the error code. `arg` only for `wait`, `click` (not `@eN` refs), `press` and `find`; capped at 80 characters and masked with `maskRemembered`; never for fill, type or eval.
  - src/browser/browser.session.ts and src/browser/browser.reap.ts: pass `by` on open and close.
  - src/browser/browser.types.ts: add `title?`.
  - src/server/browser.upstream.ts `setState`: when the active URL or title changes, save `hostPath(url)` and the title to the session with `updateSession`.
  - src/server/browser.api.ts `sessionView`: add the title, hidden in privacy mode.
  - Tests: test/browser.audit.ledger.test.ts, test/browser.audit.test.ts, test/browser.session.test.ts, test/browser.broker.test.ts.
- **T2, History API.**
  - src/browser/browser.history.ts `summarize`: replace `result` with `by`, `firstTarget`, `outcome`, `failure{verb,arg,reason,target}` and `closeReason`.
  - src/server/browser.history.api.ts: add filters `by=id,id` and `outcome`.
  - Tests: test/browser.history.test.ts.
- **T3, web helpers (new files).**
  - src/web/lib/browser.labels.ts: `placeLabel`, `stepLabel`, `outcomeLabel`.
  - src/web/lib/browser.who.ts: `driverOf(chat|by, managers)`. It reuses `callNameOf`, `projectLabel` and `ManagerAvatar`. An unknown or old row falls back to the persona nickname.
  - Tests: new test/browser.labels.test.ts.
- **T4, UI.**
  - src/web/components/browser.tile.tsx, browser.steps.tsx (also the stage's live steps), browser.history.tsx (filters), browser.history.list.tsx (day groups, outcome chip), browser.history.detail.tsx (failure callout).
  - src/web/pages/browser.page.tsx: one `useApi("/api/managers")`.
  - Docs: docs/browser.md.
  - Tests: test/browser.history.web.test.tsx, test/browser.steps.web.test.tsx, test/browser.page.t4.web.test.tsx.
- **Commands:** `bun test <those files>` and `bunx tsc --noEmit`.

**Risks and rollback**
- Old history rows have no `by`, `to` or `arg`. They show the persona nickname and the generic labels. Every new field is optional, so no migration is needed.
- `arg` could hold sensitive text. The allowlist, the masking and the 80-character cap contain it.
- The URL is saved to disk once per navigation, and only while someone is watching.
- The error-text regexes are not checked against real agent-browser output. Unmatched errors fall back to `exit-N`.
- The 300-line limit per file holds; browser.view.ts is the largest touched file at 185 lines.
- Rollback: revert each task's commits.

**Questions for the owner**
1. Can `wait` and `click` arguments be saved, with the masking and cap above? If not, the label stays generic: "Waited — timed out".
2. History rows from before this change don't record which manager ran them, so they show the persona nickname. Is that OK, or should the call name be backfilled from the audit log?

Sources: [agent-browser issue #2993](https://github.com/vercel-labs/agent-browser/issues/2993), [PR #2123](https://github.com/vercel-labs/agent-browser/pull/2123)