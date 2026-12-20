
# T-606 Plan: human replies and a live journey card

**Goal.** Owner-facing text reads like a helpful friend: plain words, a short recap of context every time, one clear next step. The Workspace shows real progress per request.
**Constraints.** No new dependencies; no extra model calls; zero setup (on by default, collapsible); files under 500 lines.
**Assumption.** Owner requests are tasks with `kind='request'` (`src/tasks/tasks.inbox.ts:128`). Subtasks link through `parent_id` (`src/tasks/tasks.mirror.ts:25`).

## Recommendation
- **Prompt:** a short rule in the prompt, with the full word list in a guide topic.
- **Check:** a pure plain-words check on the existing manager Stop hook (`src/commands/hook.verify.ts:88`). It nudges on the next turn through `appendAlert` (`src/alerts/alerts.queue.ts:50`), which `drainAlerts` already delivers (`src/commands/hook.context.ts:28`).
- **Cleaner:** a deterministic cleaner for markers our own system forces into replies, used by the web chat and by `relayText` for Telegram (`src/telegram/telegram.relay.ts:111`).
- **Journey card:** an optional `journeys` field on the Board, built on the host from tasks.db. `useBoard` already refreshes it on every turn end and every worker change (`src/web/lib/board.client.ts:37`).
- **Rejected:**
  - Blocking at Stop to force a rewrite: the owner sees two replies, it doubles tokens, and Telegram may send the first one.
  - Rewriting prose in the UI: it silently changes what the manager said.

## 1. Writing standard (every owner message: chat, Telegram, node report, sleep report)
**Structure**, about 4-8 short lines:
1. **Result first**, in one sentence: "Done", "Not done yet" or "I need your decision".
2. **Context recap** (1-2 lines): what this is about in his words, and what happened before. Never "as above", "Phase 2B" or "QC9" without saying what it was.
3. **What changed for you**: what he will see or feel, not what files changed.
4. **How sure I am**: "I checked this myself" or "not double-checked yet, because…".
5. **What's next / what I need from you**: one yes-or-no question with my recommendation, or "Nothing needed from you", plus a measured time range ("usually 10-25 min").

**Length.** About 120 words, or 60 on Telegram. Short paragraphs; bullets only for 3 or more like items.

**Tone.** Warm, a capable assistant and friend. Use "I" and "you", and the owner's language. No hype. No narrating tools. Admit mistakes plainly.

**Banned unless he asked, or explained in the same sentence** (plain Indonesian / English):

| Term | Indonesian | English |
|---|---|---|
| merge(d) | sudah digabung ke versi utama | added to the main version |
| worktree, branch | salinan kerja terpisah (usually just omit) | a separate working copy |
| commit, sha, hash | omit | omit |
| push | dikirim ke GitHub | uploaded to GitHub |
| release/tag | versi baru X siap dipasang | new version X ready to install |
| deploy | dipasang di server | put live |
| CI | pemeriksaan otomatis di GitHub | GitHub's automatic checks |
| N tests pass, targeted tests | pemeriksaan otomatis untuk bagian ini lulus | the automatic checks for this part passed |
| typecheck, lint | pemeriksaan kode | code checks |
| QCn, Phase nX, wave | putaran pemeriksaan ke-n / the phase's plain name | check round n / the phase's plain name |
| r-…, T-…, #n | the task's name in words | the task's name in words |
| worker, subagent, coder, reviewer | asisten, pembuat, pemeriksa | helper, builder, checker |
| verified / unverified | sudah saya cek sendiri / belum dicek ulang | I checked it myself / not double-checked yet |
| regression | yang tadinya jalan jadi rusak | something that worked broke |
| flaky | kadang gagal tanpa sebab jelas | fails now and then for no clear reason |
| refactor | merapikan kode tanpa mengubah fungsi | tidying code without changing what it does |
| schema / migration | struktur data / pemindahan data | data structure / moving data |
| API / endpoint | jalur data aplikasi | the app's data route |
| diff | perubahannya | the changes |
| repo | proyek | the project |
| PR | usulan perubahan | proposed change |
| e2e | uji seperti pengguna dari awal sampai akhir | a test that acts like a user, start to finish |
| rollback | kembalikan ke versi sebelumnya | go back to the previous version |
| debt | sisa yang perlu diurus | things left to tidy up |
| stalled | macet | stuck |
| paths and path:line | omit, or "file pengaturan X" | omit, or "the X settings file" |

**Before** (real):
"- Merged worktree QC9 fixes (sha 916c1983) · Phase 2B next · r-a14ba54f verified · targeted tests 119 pass"

**After (ID):**
"Perbaikan halaman Aktivitas sudah selesai dan sudah masuk ke aplikasi di laptop ini.
Konteksnya: kemarin kamu minta halaman Aktivitas dirapikan; ini putaran pemeriksaan ke-9 dari daftar itu.
Yang berubah: filter sumber sekarang punya pilihan "Semua", dan baris pengingat tidak terpotong lagi di HP.
Sudah saya cek sendiri: pemeriksaan otomatis untuk bagian ini lulus.
Berikutnya: merapikan menu samping, biasanya 10-25 menit. Belum ada yang perlu kamu lakukan."

**After (EN):**
"The Activity page fixes are done and in the app on this laptop. Context: you asked yesterday for a tidier Activity page; this was the 9th check round. What changed: the source filter has an 'All' option and reminder rows no longer cut off on phones. I checked it myself. Next: tidying the sidebar, usually 10-25 min. Nothing needed from you."

## 2. Enforcement in the product
- **Prompt.** `src/roles/prompts/manager.prompt.ts:80-87`: replace with "## Talking to the owner". Keep it to about 170 words: the 5-part structure, recap every time, no ids/hashes/jargon unless asked (full list: `claude-manager guide plain-words`), length, tone, language, and the measured ETA rule (keep line 86).
  - Line 43: replace "Tag each claim … worker <type>/<model>" with "Tell him in plain words whether you checked it yourself or a helper's work is not double-checked yet; `record_decision` takes `by` and `ver`". Keep `[unverified r-…]` as a hidden marker; the cleaner turns it into words.
  - Line 25: the request_file title and TaskCreate subjects must be short plain words the owner would use, because they show on his progress card. Subtasks of a request take `parent: T-<request id>`.
- **Guide.** New `src/guide/guide.voice.ts`, registered in `src/guide/guide.topics.ts:17` as `plain-words` (aliases "bahasa", "jargon", "plain"). It holds the table and the before/after example.
- **Check.** New `src/voice/voice.lint.ts`, pure, regex only. Fenced code blocks and quoted lines are skipped.
  - **What it flags:**
    - Hard hits: hex with both digits and letters of 7-40 chars; `r-[0-9a-f]{6,}`; `T-\d+`; `#\d+`; `QC\d+`; `Phase \d+[A-Z]?`; `\d+ (pass|fail)`; `path:line`.
    - Jargon: the banned list above, counted only when not explained (no "(", "artinya", "means" or "yaitu" within 60 characters after the word).
  - **When it fires:** on 1 or more hard hits, or on 3 or more different jargon terms.
- **Wiring:**
  - `src/commands/hook.verify.ts` `stop()`: after `closeBoard`, if the check fires, call `appendAlert(key, {kind:"voice", text:"Plain-words check on your last reply: sha → omit, worktree → 'a separate working copy'… Next time write for a non-technical reader (guide plain-words)."})`. The note is at most 240 characters (ALERT_TEXT_MAX) and costs about 60 tokens on the next prompt. There is no block and no extra turn.
  - `src/verify/verify.types.ts:86`: add `"voice"` to the Alert kind.
  - `src/telegram/telegram.send.answer.ts`: append the same one-line note to the send answer when `--text` fires the check (output the manager reads anyway).
- **Cleaner.** New `src/voice/voice.plain.ts` `plainMarkers(text, lang)`:
  - `[unverified r-…]` → "(belum dicek ulang)" / "(not double-checked yet)".
  - Lone `[verify r-…]` lines are removed.
  - Bare `r-…` ids are removed.
  - Nothing else is touched.
  - Used in `src/telegram/telegram.relay.ts:111` `relayText` and in `src/web/components/workspace.message.tsx:15` `Prose` (render only; Copy keeps the original).
- **False positives and cost.** The owner is technical, and code and paths are sometimes wanted, so code blocks are exempt and the result is a nudge, never a block. The hook path stays synchronous and sqlite-free.

## 3. Journey card in the Workspace
**Data** (host, no model tokens): `Board.journeys?: Journey[]`. Old clients ignore the field.
```ts
type JourneyStepState = "done" | "now" | "checking" | "next" | "waiting" | "stuck";
interface JourneyStep { title: string; state: JourneyStepState; who?: string; startedAt?: number; endedAt?: number; why?: string }
interface JourneyEvent { at: number; text: string; tone: "info" | "success" | "warning" | "danger" }
interface Journey { requestId: number; title: string; asked: string; askedAt: number; state: "working" | "waiting" | "done" | "stuck";
  steps: JourneyStep[]; done: number; total: number; eta: { minMin: number; maxMin: number; partial: boolean } | null; waiting: string[]; events: JourneyEvent[]; updatedAt: number }
```
- **Sources** (`src/tasks/tasks.store.ts:41,111,118,201`):
  - Which requests: this manager's `kind='request'` tasks, either open or done in the last 24 h; at most 3 open plus 2 done.
  - Steps: `subtasksOf(request)`. Fallback when there are none: this manager's non-request tasks created between this request and the next one.
  - `asked`: the history comment whose why is "owner request" (the owner's own words, 160 characters).
  - Events: from `listHistory` plus `runsOf`, as plain sentences ("Pembuat mulai: …", "Selesai, sedang dicek: …", "Dikembalikan untuk diperbaiki: …", "Macet: <why>"). At most 30 per journey.
- **Waiting on the owner:** pending approvals (`d.reg.approvalsOf`, `src/board/board.host.ts:147`) plus steps with `assigneeName === "owner"`.
- **Time left:**
  - Measured durations: per-role median and p90 from `task_runs` over the last 14 days (one SQL query, cached 10 min), passed to `roleStats()` (`src/workers/workers.stats.ts:28`). Do not call `hostRoleStats`, which scans files.
  - Running step: from max(1, median − elapsed) to max(2, p90 − elapsed). Next step: median to p90. The total is the sum.
  - A role with fewer than 3 measured runs adds `partial` ("at least"). No data at all: null, shown as "no measured time yet".
- **UI.** New `src/web/components/workspace.journey.tsx`, mounted in `src/web/components/workspace.active.tsx:197` as a sticky card at the top of the chat column.
  - **Collapsed (one line):** status dot (reuse `live.dot.tsx`), plain title, "langkah 3 dari 5", a progress bar, "sekitar 10-25 menit lagi", and an amber "Menunggu kamu" chip when something waits on him.
  - **Expanded:**
    - "Kamu minta: …" (the owner's own words).
    - Steps with icons for Selesai / Sedang dikerjakan / Sedang dicek / Berikutnya / Menunggu kamu, with helper faces (`Face`, `workspace.team.tsx`).
    - A "Perjalanan sejauh ini" timeline (new `workspace.journey.timeline.tsx`, newest first, "Lihat semua").
    - Chips for "N permintaan lain" that switch between requests.
  - **Defaults:** on by default. Collapsed below the sm breakpoint, expanded at sm and above. The open/closed choice is remembered per chat in localStorage.
  - **View logic:** pure labels and time text in new `src/web/lib/workspace.journey.ts`.
  - **Quality bar:** 280 and 390 px widths with no overflow; 44 px touch targets below sm; light and dark themes; motion only under `motion-safe`; an `aria-live` polite status; tone colors only (`docs/plans/ux-production-t563.md:30`).

## 4. Phases (file groups never overlap)
**Phase 1 (parallel)**

- **A. Prompt and guide.** Writer or coder, sonnet.
  - Files: `src/roles/prompts/manager.prompt.ts`, `src/guide/guide.voice.ts` (new), `src/guide/guide.topics.ts`, `test/roles.prompts.test.ts`.
  - The test change updates the needle at :116 and raises the caps at :136 and :147 with a comment.
  - Test: `bun test test/roles.prompts.test.ts test/guide`.
- **B. Plain-words check, cleaner and wiring.** Coder, sonnet.
  - Files: `src/voice/voice.lint.ts` (new), `src/voice/voice.plain.ts` (new), `src/verify/verify.types.ts`, `src/commands/hook.verify.ts`, `src/telegram/telegram.relay.ts`, `src/telegram/telegram.send.answer.ts`, `src/web/components/workspace.message.tsx`.
  - Tests: new `test/voice.lint.test.ts` (the real "before" example fires; the "after" example and code blocks pass) and new `test/voice.plain.test.ts`. Extend `test/hook.verify.test.ts` and `test/telegram.relay.test.ts`.
- **C. Journey data.** Coder, opus.
  - Files: `src/board/journey.types.ts` (new), `src/board/journey.build.ts` (new, pure), `src/board/journey.host.ts` (new: SQL, durations cache), `src/board/board.types.ts` (`journeys?`), `src/board/board.host.ts` (attach in the `board` handler only, not in `list`).
  - Tests: new `test/journey.build.test.ts` (step states, the fallback grouping, time left with partial and null, event sentences) and `test/board.host.test.ts`.

**Phase 2 (after C; D and E in parallel)**

- **D. Journey UI.** Coder, sonnet.
  - Files: `src/web/components/workspace.journey.tsx` (new), `src/web/components/workspace.journey.timeline.tsx` (new), `src/web/lib/workspace.journey.ts` (new), `src/web/components/workspace.active.tsx`.
  - Tests: new `test/web.workspace.journey.test.tsx`, plus browser checks by the tester at 280, 390 and 1440 px in light and dark.
- **E. Plain closing card.** Coder, haiku.
  - Files: `src/web/components/work.card.tsx` ("Done, with N debt" → "Done, 1 question for you"), `src/board/board.build.ts:101-116` (sidebar line "Pembuat sedang menjalankan tes · 3 dari 8 langkah", no "debt"; read only by `src/web/lib/board.line.ts`).
  - Tests: `test/web.work.board.test.tsx` and the board tests.

**Phase 3**

- **F. Docs.** Writer.
  - Files: `docs/managers.md`, `docs/dashboard.md`, `changes/plain-replies.improved.md` (new), `changes/journey-card.new.md` (new).

**All phases:** `claude-manager test --changed` and `bunx tsc --noEmit`.

## Risks and rollback
- **Prompt size:** about 60 extra words; offset by tightening lines 80-87. Rollback: revert the commit.
- **Nagging:** at most 1 nudge per reply, advisory only. Rollback: remove the `appendAlert` call in `hook.verify.ts`.
- **Wrong fallback grouping** (steps attached to the wrong request): the prompt's `parent: T-n` line makes linking explicit. The card shows only what it knows.
- **Board payload and speed:** journeys are built only in the `board` verb (not in `list`), capped at 5 journeys × 30 events. Rollback: drop the field, and the UI hides itself.
- **Cleaner hiding a real marker:** it only matches the exact verify token shapes, and Copy keeps the raw text.

## Questions for the owner
1. Call him "kamu" (friend) or "Anda" (polite)? Recommend "kamu".
2. Technical detail (versions, file names): fold it under one "Detail teknis" line at the end, or leave it out? Recommend folding it.
3. Should the check only nudge the manager for its next reply, or force a rewrite of the current reply (doubles tokens, two messages)? Recommend nudge only.
## Manager decisions (2026-12-20; owner said "setuju dan kerjakan" before the plan was done)
1. Form of address: mirror how the owner already talks and is addressed in the conversation (this owner: "Pak"/"Bapak", warm and polite). No forced "kamu" or "Anda"; never switch mid-conversation.
2. Technical detail (versions, file names, ids) goes under one short "Detail teknis" line at the end, only when useful.
3. The plain-words check only nudges the next reply; it never forces a rewrite of the current one.
4. Group A also keeps the manager prompt within the size caps in test/roles.prompts.test.ts, including the note-picture line T-609 added (that line currently breaks the 2 size tests on main).

## Owner screenshot findings (note picture, 2026-12-20) — add to Phase 2
5. Language drift: short progress messages switched to English while the owner writes Indonesian. The "Talking to the owner" rule (A) and the plain-words check (B) also flag an owner-facing reply in a different language than the owner's last message.
6. Raw tool rows (e.g. `export PATH=... && B=worktree-agent-...`, `SendMessage`) sit between the manager's messages. Group D folds consecutive tool rows into one quiet line ("3 langkah kerja · 13 dtk", expandable), collapsed by default for the owner.
7. Worker chips read "Cody  T-592 Phase 2B ..." — group D/E show the plain task title (what is being done) instead of internal phase labels; ids only in the tooltip.
8. The chat title is still the first relayed message ("Relayed by the laptop manager. Owner order…"). Group E: the title follows the current request in plain words (auto-retitle unless the owner renamed it).
