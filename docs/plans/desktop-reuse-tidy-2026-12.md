# Mouse & keyboard: use what is open, close what you opened (T-2569)

The owner, 31 Dec 2026: "pada mouse dan keyboard terindikasi selalu membuka tab baru atau jendela baru atau app baru padahal sudah ada yang terbuka kebiasaan ini membuat terlalu banyak jendela yang terbuka dan dibiarkan"

Two wishes: use the tab, window or program that is already open; close again what the agent opened itself.

Decided by the manager on top of the design below:
- No program is ever ended: without a window it is in nobody's way, and ending it can stop a download or music.
- `release --close` drops text only when all of this is proven: the agent's own step (cmd+n, New, New Window) made the window, only that agent typed in it, and the owner's hand was watched the whole time and never used it. Otherwise the window is closed in the ordinary way; when macOS asks to save: Cancel, and it stays. A window that came with the start of its program: see `empty` below.
- The native helper (`native/`) is not touched.
- When a fact is missing (no window list, no title, two equal titles) nothing is recorded or closed: a window left open is a smaller fault than a window of the owner closed.

## Cause
1. No text tells an agent to reuse or close anything (`src/guide/guide.desktop.ts:8-16`, `src/voice/quick.words.ts:36-43`).
2. `app` never says the program already ran (`src/server/desktop.step.ts:450`). `open -a` (`desktop.deps.ts:101`) may itself make a window, and the habitual cmd+n adds a second.
3. Nobody records what a chat opened: `release` only frees the lock (`desktop.broker.ts:981-998`), and everyday `clean` leaves documents open (`scripts/desktop.everyday.ts:118`).

## Choice
- **A. Prompt only:** fails for an agent that forgets.
- **B. The dashboard keeps a list of what each chat opened (chosen):** holds without the agent, no owner step, helper stays frozen.
- **C. Helper events or a separate space per agent:** thaws the helper; the owner's logged-in windows are lost.

Others do the same as B: agent tabs in [their own group](https://www.usecarly.com/blog/what-is-claude-in-chrome/), closing [only owned tabs](https://github.com/junyeong-nero/kitsune/issues/139), test runners [ending the app in teardown](https://github.com/mwdearing/health-nutrition/pull/834). I read search summaries only, no vendor document.

## Brief 1: list and rules (first)
Files: new `src/desktop/desktop.opened.ts`, new `src/desktop/desktop.windows.ts`, `src/server/desktop.deps.ts`, `test/desktop.rig.ts`, `test/desktop.api.test.ts` (fake deps), new `test/desktop.opened.test.ts`.

**A1. `desktop.opened.ts`, pure:**
```ts
interface Opened { agent: string; kind: "window"|"tab"; pid: number; bundleId: string; app: string;
  windowId: number; title: string; wrote: boolean; his: boolean; start: boolean; told: boolean; made: boolean; sure: boolean }
createOpened(): { add, of(agent), drop(entry), wrote(windowId), titled(windowId, title), sample(frontId, paused), unwatched(), others(agent, windowId, pid), size() }
isBlank(title); siteOf(text); opener(act): "tab"|"window"|null; plan(entry, now, close): "close"|"discard"|"keep"
```
- `isBlank`: Untitled, Start Page, New Tab, Favorites, Tanpa Judul, Halaman Awal, Tab Baru; ignore a number or "— Edited" at the end.
- `siteOf("https://www.youtube.com/")` = "youtube"; null with a path, query or space.
- `opener`: cmd+t, cmd+n, or a menu path ending in New Tab / New Window / New.
- `titled`: a changed title clears `wrote` (saved, or page loaded).
- `sample`: `his = true` when the entry is in front while the owner's hand is active, or came to the front without a step.
- `start`: a window a newly started app brought itself. It closes only if blank, is never used instead of a new one, and its text is dropped only with `empty`: TextEdit brings back the owner's unsaved "Untitled" that way.
- `empty`: the proof of a `start` window in place of `made`, only in TextEdit. Directly before the agent's first step there, one look and one read of its single text area found nothing, under a blank title without "Edited". A tab opened in the window takes it away, and a second text area at the close keeps the window.
- `made`: the agent's own step to open a window made it. `sure`: since then the owner's hand was watched without a gap and no other agent worked in it. Text is dropped only with both (in a `start` window: with `empty` and `sure`). `young`: a list started the program, so a draft of the owner may come back in the step of cmd+n; one window more than the steps opened, or one that nobody recorded, takes `made` away. Only windows that were once on the screen count (programs hold others that never are), and the last count is just before the close step.
- `others`: another agent worked in the window, so it counts as used by somebody else (`his`); that agent never gets it as its own.

**A2. `desktop.windows.ts`:** `listWindows(onScreen: boolean): {id, pid}[] | null`. `bun:ffi` on `CGWindowListCopyWindowInfo`, layer 0 only, front to back; no titles. Null on any failure: then nothing is recorded or closed. Run it 100 times on this Mac: over 10 ms per call, stop and report. Also check with `desktop see` that a YouTube tab is a `tab` named "YouTube".

**A3. `BrokerDeps`:** `windows(onScreen)`, `isRunning(bundleId)` (`lsappinfo find bundleid=…`). Rig: settable fakes.

## Brief 2: hooks and tidy-up (after 1)
Files: new `src/server/desktop.tidy.ts`, `desktop.broker.ts`, `desktop.step.ts`, `desktop.runs.ts`, `src/desktop/desktop.types.ts`, `src/server/desktop.api.ts`, `src/commands/desktop.command.ts`, new `test/desktop.tidy.test.ts`, `test/desktop.{runs,command}.test.ts`. The large files get thin calls only.

**B1. Record (`runs.stepAll`).** At list start keep `windows(false)`. Before each step and after `lastLook`, any new on-screen id with `turn.pid` becomes an entry. If `hands` changed since the list began, it is only marked known. After `app`: program was not running = its windows are `start`; it ran without windows = the new one is an entry. A tab opener without a new window = a `tab` entry. `fill`, `type`, `draw` set `wrote`. Agent `quick-voice` is never recorded.

**B2. Reuse (`step`, before sending an opener):**
- Tab opener, then `type`/`fill` of a bare address, then `key enter`: `find` a tab with exactly that site name (`ms: 0, still: true`). One hit: click it and mark the next two steps done. Voice too.
- Browser at a blank page: send cmd+l instead. Not for voice.
- cmd+n while the window at work is this agent's entry without text, and not a `start` window: send nothing.
- cmd+n with 3 typed windows of this agent in that app: refuse.

**B3. Tidy (`createTidy(host).run(agent, close)`).** `release` becomes async and tidies in `inTurn` before `lock.release`, at most 8 s. Each entry is pinned with `behind: {pid, windowId}`.
- Window: `window close`. If the answer has `asks`: click its one Cancel / Batal, else `key esc` (the helper refuses that behind other windows), and keep. A question not seen to go is told.
- Tab: click it by its unique title, check the title and, directly before the press, that its window is still the program's main one; cmd+w, click the former tab again.
- Keep if: in front at the end, `his`, `wrote`, title not found, or a protected program.
- New `ActOptions.tidy: true | "discard"`, handled in `weigh`: a verdict `ask` becomes a refusal, so the owner is never asked. "discard" lets only risk `delete` pass.
- `desktop release --close` (`AgentCall` release gets `close?: true`) also closes the agent's kept front window and its typed, untouched ones. With every proof (`mayDrop`) it presses Delete / Don't Save / Hapus / Jangan Simpan, and only when the look holds exactly one such button, one Save and one Cancel; else the question is taken back as above. Never `his`.
- Kept entries become `told`; a later plain release ignores them.

**B4. A chat that forgets or dies:** one `deps.after(600_000)` per agent, renewed by each call, runs the same tidy. Mac busy, paused or locked: again after 60 s, 10 times, then drop. Sampling every 2 s runs only while entries exist. The helper stops watching the owner's hand 130 s after its last request, so for these 10 minutes at most the sampling sends `settle {fills: true}` once a minute (it reads and touches nothing); a time without watching takes `sure` from every entry, and what is in front then is `his`. End of a list or turn closes nothing, as the chat may go on.

**Exact words** (`ActResult.tidied?: string[]`, printed under "Released."; titles never logged)
- `app`: `it was already running; "Letter" is in front: work there instead of opening another`
- Tab found: `the tab "YouTube" was already open and is used; no new tab`; its two steps: `not needed`
- Blank page: `this page was empty and is used; no new tab`
- Empty window: `the window you opened is still empty and is used; no new window`
- Refused: `You left 3 windows with your text open in TextEdit. Work in one of them, or close them with "claude-manager desktop release --close". Nothing was sent.`
- Release: `Closed 2 windows and 1 tab you had opened.`
- `Left open: "YouTube" in Safari, in front. If the owner did not ask for it: claude-manager desktop release --close`
- `Left open: "Untitled" in TextEdit, with text you typed. If it was only a test: claude-manager desktop release --close`
- `Left open: "Notes" in TextEdit, the owner or another agent may have used it.`

## Brief 3: instructions and everyday (parallel to 1)
Files: `src/guide/guide.desktop.ts`, `src/voice/quick.words.ts`, `scripts/desktop.everyday.ts`, `scripts/everyday/mac.ts`, `test/quick.words.test.ts`, `test/desktop.everyday.test.ts`.
- Guide line 16: `Use the window or tab that is already open. When you are done: "claude-manager desktop release"; it closes what you opened and says what stays. Add --close when what stays was only a test.`
- Voice rule: `If the screen shows a tab or window with what he wants, click it; open a new one only when he says new.`
- `clean`: for TextEdit, Preview and Numbers that ran before, close documents whose path is under the task folder, without saving (existing `jxa`).

## Cases
| # | Case | Expected |
|---|---|---|
| 1 | Voice "buka Safari" | stays |
| 2 | Voice "buka YouTube", tab exists | that tab, no new one |
| 3 | Voice "buka tab baru" on Start Page | new tab |
| 4 | Agent cmd+t on Start Page | cmd+l |
| 5 | `app "TextEdit"` makes Untitled, then cmd+n twice | one new window; the second cmd+n uses it |
| 6 | Agent opens 2 empty windows, returns to the old one, releases | both closed |
| 7 | Typed Untitled, release | stays, told |
| 8 | Same, `--close`, every proof there | discarded, no question |
| 9 | Typed, saved, not in front | closed |
| 10 | Chat opened YouTube, in front | stays, told |
| 11 | Owner opens a window during the list | never recorded |
| 12 | Owner clicked the agent's window | stays, also with `--close` |
| 13 | Close asks to save | Cancel, stays |
| 14 | Agent never releases | same tidy after 10 min |
| 15 | Another agent works then | retried after 60 s |
| 16 | App started by agent, no window left | the program stays |
| 17 | Started app restores old documents | stay |
| 18 | Finder window by cmd+n, not in front | closed |
| 19 | Two tabs with the same title | stay |
| 20 | Window list fails | as today |
| 21 | Fourth typed window | refused |

**Tests:** 4, 5, 11, 20, 21 in `desktop.runs`; 6-10, 12-19 in `desktop.tidy`; 1-3 in `desktop.runs` with agent `quick-voice`; when text may be dropped in `desktop.tidy.proof` and `desktop.tidy.young`; rules in `desktop.opened`; printed words in `desktop.command`. Run `bun test <those files>`.

**On the screen:** open one TextEdit letter and Safari with YouTube. Let an agent make two empty documents, go back to the letter and release: only the letter is left. Say "buka YouTube": the tab count stays the same.

## Risks and rollback
- "discard" passes one safety rule. Test that it needs `--close` and every proof; a missing one closes in the ordinary way.
- Typed text of a chat that forgets stays: up to 3 windows per app and chat. Closing it would break your unsaved-work rule.
- A dashboard restart forgets the list; those windows stay.
- The 43 old windows cannot be proven ours; the owner closes them.
- Rollback: revert Brief 2; nothing is stored.

**Questions for the owner:** none.

Sources: [usecarly](https://www.usecarly.com/blog/what-is-claude-in-chrome/), [kitsune #139](https://github.com/junyeong-nero/kitsune/issues/139), [health-nutrition #834](https://github.com/mwdearing/health-nutrition/pull/834)