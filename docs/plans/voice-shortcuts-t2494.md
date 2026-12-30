# Voice shortcuts, tooltips, settings and search (T-2494)

Asked for on 2026-12-30: keys for dictation (tap or hold), conversation (start, pause, end) and voice replies; the key in every tooltip; keys that can be changed in Settings; keys shown in search; other buttons that deserve one. What other apps use: `docs/research/voice-shortcuts-2026-12.md`.

## Decided

| Action | Key | Behaviour |
|---|---|---|
| Dictation | ⌥V (Alt+V) | Tap: start, tap again: stop. Held 400 ms or longer: talk while held, release writes the words. Esc drops the clip. The words go to the message box. |
| Conversation | ⌥⇧V | Start, pause, go on. Esc stops a reply first, then ends the conversation. |
| "This is for you" | ⌥V during a conversation | Held or tapped: the words that follow are surely for the manager, whatever the judge says. |
| Voice replies | ⌥⇧S | On and off. |
| Message box / Just a question / Attach a file | ⌥⇧M / ⌥⇧Q / ⌥⇧U | Focus / switch / open the file picker. |

- Holding Space is not used: it types, scrolls, presses buttons and stops a reply already.
- Overrides belong to the user (`config.json`), not to one browser.
- Settings gets its own Shortcuts section; the `?` sheet links there.
- Stage 2 (keys that work while another app is in front) comes after this and must not be blocked by it.
- After T4: a hands-on check in Chrome on a Mac (permission prompt, loss of focus). Edge on Windows when a Windows machine is at hand.

One small key table holds each action's default and the user's override. The listening rules, the rows in `shortcuts.list.ts`, tooltips and search all read it. Overrides go in `config.json` (key `shortcuts`), so they belong to the user, not one browser; the settings table already supports lists (`src/control/config.change.ts:45`). Tap/hold limit is **400 ms**.

**Hold Space: no.** It already stops speech, scrolls and presses buttons; ⌥V does the same job.

## Interfaces
`src/shortcuts/shortcuts.chord.ts` (new)
- `Chord {code, mod?, alt?, shift?}`, where `mod` is Cmd or Ctrl
- `parseChord` / `formatChord`, e.g. `dictate=Alt+KeyV`. Use code names, never `/` or `\`, because `config.api.ts` hides values containing them.

`src/web/lib/shortcuts.keys.ts` (new; imports no rule file, to avoid cycles)
- `ActionId`, `DEFAULTS`, `hears(id,e)`, `pressOf(id,mac)`, `keyLabel(id,mac)`, `ariaKeys(id)`, `useKeyLabel(id)`
- `setOverrides`, `loadShortcuts()` (at start and on window focus; defaults until loaded), `problemOf(id,chord)`, `setRecording(on)`
- Alt chords match `code`. Others match the typed letter as today, so Dvorak ⌘K survives.

## Tasks (paths under the repo root; `lib/`, `components/` = `src/web/…`)

**T1 Key table and rules** (first)
- Files: the two new files; `lib/` `shortcuts.ts`, `shortcuts.list.ts`, `workspace.floats.ts`, `notes.float.ts`, `presence.menu.ts`, `screenshot.keys.ts`, `shell.routes.ts`, `workspace.folders.ts`, `workspace.sidebar.keys.ts`, `workspace.tray.ts`; `src/web/app.tsx` (calls `loadShortcuts`).
- Rule functions keep their names and call `hears`. Rows take `press` from `pressOf` and gain `id`. Rows with several or bare keys (`?`, 1–9, 1–5, Y/N, J/K, G) stay fixed.
- Tests: `test/shortcuts.keys.test.ts` (new), `test/web.shortcuts.test.tsx`
  - no override → every current row still heard
  - Notes → ⌥⇧X → X heard, N not, row shows X
  - broken or unknown entry → default
  - AltGr → not heard

**T2 Labels** (after T1)
- Files: `lib/workspace.floats.use.ts`, `lib/palette.verbs.ts`; `components/` `ui/icon.button.tsx`, `approval.card`, `jobs.float`, `people.float`, `reminders.float`, `notes.float`, `workspace.header.more`, `speech.buttons`, `chat.next`, `workspace.projects`, `workspace.projects.header`, `workspace.projects.strip`, `workspace.projects.find`, `workspace.rail.compact`, `workspace.panel.tabbar`, `shell.sidebar`, `presence.pill`, `command.palette` (all `.tsx`).
- Replace constants computed at load (`JOBS_SHORTCUT` and similar) with `useKeyLabel`. Hide caps with `[@media(pointer:coarse)]:hidden`, as `search.field.tsx:72` does.
- Tests: `test/shortcuts.labels.test.tsx` (new)
  - override → tooltip and `aria-keyshortcuts` show the new key
  - source scan finds no literal key label for an editable action
  - also run `web.header.more`, `web.ui.controls`

**T3 Dictation key** (after T1)
- Files: `lib/voice.keys.ts` (new), `lib/mic.record.ts`, `lib/companion.focus.ts`, `components/mic.button.tsx`, `components/speech.controls.tsx` (already app-wide; mounts the listener).
- `voice.keys.ts`: a pure hold machine with injected clock, plus `offerVoice({root, managerId, dictate, replies})`, called by mounted mics.
- `useMic` gains `begin()` and `finish()`. The mic opens on keydown.
- The hold ends on keyup of the letter or a modifier, blur, hidden, pagehide, or any later event with `altKey` false.
- New voice keys take left Alt only on Windows/Linux; both Options on a Mac.
- `companion.focus.ts:240`: a letter pressed with Alt ends point mode, otherwise ⌥V shows the pointing reticle.
- Tests: `test/voice.keys.test.ts` (new), `mic.record`, `web.companion.focus`
  - up at 150 ms → stays on; next press → one stop
  - up at 900 ms → stop and write
  - blur while held → stop; repeat → nothing
  - Esc, then keyup → clip dropped once
  - release while asking → tracks stopped, state idle

**T4 Conversation and replies keys** (after T3)
- Files: `lib/conversation.app.ts`, `lib/conversation.loop.ts` (one hook), `components/voice.button.tsx`, `components/conversation.button.tsx`.
- Hook `forMe(down)`:
  - Down: cut the reply, resume if paused, set `press={until:null}`; if he is already speaking, also `pressed=true; tail=null`. `tail` must go because an echo match holds even a pressed turn.
  - Up after 400 ms: `endTurn()` if hearing. A short tap marks only the next words.
  - `conversation.gate.ts` stays as is.
- ⌥⇧V: start, pause, go on; nothing while plain dictation runs. ⌥⇧S runs the replies button's own handler.
- Tooltips say what each button does, with its key.
- Tests: `conversation.app`, `conversation.send`, `web.voice.controls`
  - hold → sent although the gate says hold, also on an echo match
  - ⌥⇧V three times → start, pause, resume
  - first Esc stops the reply, second ends

**T5 Settings and search** (after T1)
- Files: `src/shortcuts/shortcuts.config.ts` (new), `src/control/config.settings.ts`, `src/config/config.store.ts`; `lib/` `settings.sections.id.ts`, `settings.registry.ts`, `settings.registry.id.ts`, `palette.words.ts`, `palette.sources.ts`, `palette.shortcuts.ts` (new); `components/` `settings.nav`, `settings.sections`, `shortcuts.settings` (new), `shortcuts.list`, `shortcuts.sheet`, `command.palette.body` (`.tsx`); `docs/configuration.md`.
- New section `#/settings/shortcuts` draws the same `Rows` with Change and Reset; the `?` sheet links there. Search shows each action with its current key; Enter opens its row.
- Setting: list, default `[]`, `check` by `parseChord`. No migration.
- Tests: `test/shortcuts.settings.test.tsx` (new), `settings.registry`, `settings.routes`, `config.command`, `web.palette.settings`
  - save → sheet, tooltip and search all change
  - swap → one PUT
  - 412 → re-read, old key kept
  - phone → rows without buttons

**T6 Other keys and docs** (last)
- Files: `components/workspace.composer.tsx`, `lib/shortcuts.keys.ts`, `lib/shortcuts.list.ts`, `docs/dashboard.md`, `CHANGELOG.md`.
- Tests: `web.shortcuts`, `web.workspace.box`: each key acts once and types nothing.

**Order:** T1 → (T2, T3, T5 in parallel) → T4 → T6. No file is shared within the parallel group. T1 adds the three voice rows to the top list (10 → 13; update that test), so merge T1–T4 together or the sheet lists dead keys. Each task: `claude-manager test --changed`, `bunx tsc --noEmit`.

## Cases
1. **Typing:** capture listener with `preventDefault`, also on repeats, so no √ is typed.
2. **Focus lost while held:** counts as release, at any duration; the words so far are written. A tapped recording goes on visibly, as a click does today.
3. **Permission prompt:** released or blurred while asking → dropped, with "The microphone was not open yet. Press the key again." A quick tap goes on after Allow.
4. **No message box:** ⌥V and ⌥⇧S do nothing and leave the key alone. ⌥⇧V uses `targetOf()` (Central, else the open chat), else nothing.
5. **Who gets the key:**
   - Two tabs: the focused one.
   - Dialog: only a mic inside it; a running conversation still pauses.
   - Terminal and editor keep their keys through `inOwnKeys` (`notes.float.ts:124`). I did not read its selector, so T3 must confirm it covers both.
   - Several mics: the one with focus, else the last mounted composer.
6. **Bad key:** the old key stays until a new one is accepted.
   - Used: "This is the key for Notes", with Swap.
   - Bare letter, or Shift plus letter: "Add Alt or Cmd/Ctrl."
   - Browser or editing key (⌘W, ⌘C, Alt+D, Edge's Alt+Shift+B/I/T): refused with the reason. Some never reach the page.
7. **No keyboard:** caps hidden on touch.
8. **Repeats:** `e.repeat` ignored. Two quick taps = start, then stop.

## Other actions
**Deserve a key (3)**
- Message box, ⌥⇧M: the most common return after reading.
- "Just a question" switch, ⌥⇧Q: used mid-typing.
- Attach a file, ⌥⇧U: same reason.

Save for later already has ⌘S; only show it in the tooltip.

**Do not**
- Send, Send now, Stop, end conversation, drop clip: have Enter, Ctrl+Enter or Esc.
- Tasks and other pages: ⌘K.
- Notes mic: ⌥V works when Notes has focus.
- Model options, companion pop-out: rare.
- Delete and other destructive buttons: a slip costs too much.

## Stage 2 must not be blocked by
Chords stay plain data, and voice actions stay callable without a `KeyboardEvent`.

## Risks and rollback
- Whether `preventDefault` beats Windows browser keys is untested. ⌥⇧M/Q/U are absent from the research list, not proven free.
- Chrome on Windows lists Alt+Shift+N and A, which we already use. Left as is; users can now change them.
- `conversation.loop.ts` is being edited by others: rebase T4 just before merging.
- Rollback: revert T6 to T1 in reverse. A leftover `shortcuts` key should be harmless (not tested); `config set --reset` syntax not checked.

