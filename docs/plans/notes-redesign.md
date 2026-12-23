# Notes redesign (T-1021)

**Goal:** the owner sees at once what a note is, finds it fast, and always reaches what was really said.
**Constraints:** plain markdown files, no silent migration, no new dependency, spoken text hidden in privacy mode.
**Recommendation:** derive the kind from what is stored, use one filter bar with server counts, and give the open note tabs `Summary | Original text`. The page and the Workspace panel share one note body.

## (a) What is wrong today
**High**
1. The original text comes after the editor, action items and decisions (`src/web/components/notes.pane.tsx:72-75`), and the editor is at least 50vh tall (`notes.editor.css:3`).
2. The Workspace panel has no player and no original text (`notes.float.note.tsx:43-58`). A recording opened there really is only a summary.
3. Voice notes don't exist. The mic is only in the chat box (`workspace.composer.tsx:321`), so nothing records that a note was spoken.

**Medium**

4. Filters take several rows. Tag counts are computed but not shown (`notes.list.tsx:97-111`), other tags vanish once one is picked (`:118`), and the tag is lost on reload (`notes.page.tsx:53`).
5. Groups have no counts and no Yesterday, and everything older than a week is "Earlier" (`notes.view.ts:95-108`). They are built after the 20-row cut (`notes.list.tsx:117,138`), so counts there would be wrong.
6. Five actions have equal weight, with Delete beside Pin (`notes.actions.tsx:23-41`).
7. The formatting toolbar is always on (`notes.editor.tsx:71`).

**Low**

8. The page never passes the row actions it already has (`notes.page.tsx:107`).
9. Every player tick would re-render all text lines (`recording.panel.tsx:151,306`).

## What other apps do
| Taken | Source |
|---|---|
| Notes and transcript as tabs under the title; a summary line opens its quote, then jumps to it | [Granola](https://docs.granola.ai/help-center/taking-notes/ai-enhanced-notes), undated, read 2026-12-23 |
| Hover a citation for the quote, click to jump | [Notion](https://www.notion.com/help/ai-meeting-notes), undated, read 2026-12-23 |
| Tap text to play; Find in Transcript; Copy Transcript | [Apple Notes, iOS 26](https://support.apple.com/guide/iphone/record-and-transcribe-audio-iphbe11247b5/ios), search excerpt |
| Pinned on top, then Today, Yesterday and so on | [Apple Notes on Mac](https://support.apple.com/en-ca/guide/notes/apd000074a4e/mac), search excerpt |
| Correct a transcript in place | [Otter guide, 2025-07-04](https://www.enterprisetimes.co.uk/2025/07/04/how-to-edit-the-transcript-in-otter-ai/), search excerpt |
| Summary traced back to transcript | [Plaud v4](https://support.plaud.ai/hc/en-us/articles/63429903723545-What-s-new-in-Plaud-Mobile-App-for-v4-0-x-or-later), search excerpt; page returned 403 |

Nothing useful found for Bear or Craft. Voice Memos itself was not checked.

## (b) Design

### 1. Kinds
| Kind | Rule |
|---|---|
| Recording | has a `rec.json` (known today) |
| Voice | has `<project>/.voice/<id>.json`, written when the owner speaks into the note's new mic |
| Text | everything else: typed, edited by hand, CLI, managers |

- The kind is never written into the markdown, so there is no migration and no etag conflict with autosave.
- `.voice/<id>.json` keeps each spoken passage unchanged. That is the voice note's "Original text".
- Once spoken into, a note stays Voice even if typed in later.
- **Old notes:** past dictation left no mark, so those notes show as Text. The empty Voice filter says: "Notes you speak with the mic in a note appear here."
- **Telegram:** a voice note reaches the manager as text and its audio is never stored (`telegram.listen.ts:17`). A note the manager writes from it is Text by that manager.

### 2. Filters
- **Row 1:** search. **Row 2:** `All 12 · Recordings 2 · Voice 1 · Text 9`, then a `Filter` button.
- **The Filter popover** has Project, Written by, Tag and Group by, each option with its count. It replaces the header's project select and the author and tag rows.
- Active filters are chips with ×, plus "Clear all". Search and filters combine.
- **Remembering:** filters live in the URL, so reload, back and links keep them. A fresh visit starts at All, so a forgotten filter never hides notes. Only Group by is saved in the browser.
- **Keyboard:** `/` focuses search, Esc clears it, J/K/Enter/P work as now. Phone: chips scroll sideways, 44 px targets.

### 3. Groups
- **Default:** Pinned, Today, Yesterday, This week, then months ("November 2026"), by last change.
- **Optional:** by kind, tag or project. A note with several tags appears under its first one; untagged notes come last.
- Headers are sticky, show a count and collapse. Closed groups are remembered and their rows are not rendered, so J/K skips them.
- **Row:** kind icon, title, time on the right; a preview of up to 2 lines; then length or "Recording now" / "Writing the text…", author if not "You", project under All, tags.

### 4. Original text
- **Tabs:** `Summary | Original text · 12 min` (Voice: `Note | Original text`; Text: none).
- It opens on Summary, or on Original text while no summary exists.
- **Tools:** search inside (hits marked, next/previous), Copy, Download .txt. Reuse `fullText` (`notes.rec.lines.ts:62`) and `saveAs` (`people.file.tsx:18`).
- **Lines:** the time button shows "Said at 14:02". Clicking the text also plays, unless text is being selected.
- **Following:** the current line is highlighted and scrolled into view. Scrolling by hand stops that and shows "Back to now".

| State | Shows |
|---|---|
| Still writing | Finished lines, then "14 of 62 parts written" |
| Part failed | "This part could not be written.", Play if audio exists, Try again |
| Audio deleted | Text stays; times are plain, no player |
| Privacy mode | "The recording is hidden in privacy mode."; nothing fetched |
| No words | "No words were heard in this recording." |

- **It stays unchanged:** note edits and new summaries never touch `rec.json` text.
- **Misheard word (wave 2):** "Fix this line" stores a correction beside the original, marked "corrected", with "Show original" and "Undo". The next summary uses it.
- **Jump from a bullet (wave 2):** not possible for existing summaries, because no link is stored. New ones store segment numbers. Label: "about 4:30", since a segment lasts 30-60 s. An edited bullet loses its link.

### 5. The open note
```
1440, recording
┌ Notes ─────────────────────────────────────────────────────── [Trash] ┐
│ [+ New note] [● Record]│ Interview at the office            📌  ⋯     │
│ [🔍 Search notes     ] │ Today 14:02 · 12 min · project · #work #+    │
│ All12 Rec2 Voice1 Text9│ ▶ ━━━●────────────  4:31 / 12:04   1×        │
│ [Filter]  #work ×      │ Summary | Original text · 12 min      Saved  │
│ PINNED 1             ▾ │ ──────────────────────┬───────────────────── │
│ ≡ Release list    2 h  │ • Budget was agreed   │ ACTION ITEMS 2       │
│ TODAY 2              ▾ │ • Launch moves to May │ ☐ Send quote  [Task] │
│ ◉ Interview…    14:02  │ ## Decisions …        │ DECISIONS 1          │
│   Budget was agreed…   │                       │ Launch in May [Save] │
└────────────────────────┴───────────────────────┴──────────────────────┘
1440, text: no player or tabs
│ Idea: one inbox                                          📌  ⋯       │
│ Yesterday · project · #idea                                   Saved  │
│ 212 words · / for headings, lists, tables                 [🎤 Talk]  │
│ (while typing, this row becomes the formatting tools)                │

390, list               390, recording          390, text
┌─────────────────┐   ┌─────────────────┐   ┌─────────────────┐
│ [+ New] [● Rec] │   │ ← All notes 📌 ⋯│   │ ← All notes 📌 ⋯│
│ [🔍 Search    ] │   │ Interview at…   │   │ Idea: one inbox │
│ All12 Rec2 Voi… │   │ Today · 12 min  │   │ Yesterday #idea │
│ [Filter]        │   │ ▶ ━●───── 4:31  │   │ 212 words  [🎤] │
│ TODAY 2       ▾ │   │ Summary|Original│   │ Text…           │
│ ◉ Interview 14:0│   │ • Budget…       │   └─────────────────┘
└─────────────────┘   │ ACTION ITEMS 2  │
                      └─────────────────┘
```
- **Pin** stays visible. **More (⋯)** has History, Write the summary again (Text and Voice: Summarise with manager), Copy link, Make a research file, Make a plan, Delete audio. Under a line, in red: Move to trash.
- **Editor strip:** one row of fixed height, so nothing jumps. It shows word count and mic, and becomes the formatting tools while focus is inside the editor.
- **Sticky under the top bar** (`top-12`): player, tabs and strip. From `md` up the list pane scrolls by itself.
- **Side column** (action items, decisions) appears only with content and at least 56rem of pane width; else it goes below. At 1000 px: list 18rem, no side column.
- **Empty space:** the editor's minimum height is 40vh for text notes and 6rem with a recording.
- Colours use existing tokens only; check light and dark.

### 6. Smart features
| Feature | Cost | Risk | Wave |
|---|---|---|---|
| Title of a recording from its summary | runs today, no extra | wrong title; he can edit | exists |
| Search all spoken text; the hit opens at that line | free, local | privacy; see (c) | 2 |
| Bullet jumps to where it was said | inside the summary call | wrong segment; the quote is shown | 2 |
| Make all tasks at once | free | he sees the list and clicks | 2 |
| Suggest existing tags found in the text | free | noise; one click, at most 3 | 3 |
| Remind me, when an item names a time (`splitQuickAdd`) | free | text notes only until it is proven that a reminder's words never instruct a manager | 3 |
| Related notes (shared tags and title words) | free | weak matches; at most 3 | 3 |
| Ask a manager: opens a chat with the note quoted | a manager turn, only when he sends | recorded words go as an untrusted quote (`introOf`) | 3 |

**Runs automatically and costs money:** only today's text and summary after Stop.
**Don't build:** speaker names, live transcript, semantic search, chat over all notes, automatic tasks, automatic new summaries, folders.

### 7. Other states
- **Empty:** "No notes yet" with New note and Record. No match: name the filters and offer "Clear all".
- **Loading:** skeleton rows; the old list stays during a refresh.
- **Host offline:** keep the last list, say "Can't reach the host. Showing the last list.", retry while visible.
- **Recording now:** the row updates when the recorder's phase changes. While text or summary is being written, the list is read every 10 s.
- **Long lists:** ask for 200 notes (the API maximum). If more match, the last group's count shows "+" and the "Showing 200 of N" line stays.
- **3 hours:** about 180-360 lines, so no virtualising. Use `content-visibility` as in `workspace.chat.tsx:32`, and memo rows that get only `isCurrent`.
- **Accessibility:** use `ui/tabs.tsx` with labelled panels, `aria-expanded` on groups and `aria-pressed` on chips. Announce search hits, not playback.
- **Reduced motion:** jump instead of smooth scrolling.

## (c) Data and API
```ts
// wave 1, src/notes/notes.types.ts
export const NOTE_KINDS = ["recording", "voice", "text"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export interface SpokenPassage { at: number; text: string }          // epoch ms
export interface NoteFacets { kind: Record<NoteKind, number>; by: Record<NoteAuthorKind, number>;
  tags: { tag: string; count: number }[]; projects: { project: string; count: number }[] }
// NoteMeta += kind?: NoteKind     Note += spoken?: SpokenPassage[]
// NotesListArgs += kind?          NotesPage += facets?: NoteFacets
// NotesVerbs += "notes.voice.add": { args: { id: string; text: string }; result: { ok: true } }
// .voice/<id>.json: { v: 1, items: SpokenPassage[] }, mode 0600, written with writeAtomic
```
- `GET /api/notes?kind=` returns `facets`. Each facet is counted with all other filters applied, but not its own.
- `queryNotes` gets the recording and voice ids from the host and matches with `json_each`. `notes.db` keeps its schema.
- `POST /api/notes/:id/voice { text }` takes at most 20,000 characters. Agents get 409, privacy mode 403. It needs an `EXEMPT` entry (`ops.catalog.ts:142`).
- `notes.get` adds `spoken`, except for agents.
- **Privacy:** add `"tag"` to `TEXT_KEYS` (`notes.privacy.ts:10`), else the tag facet leaks.

**Wave 2**
- `RecSegment.fixed?: string`; `textLines` prefers it and skips the overlap cut for that line. `appendPart` clears it.
- `POST /api/recordings/:note/fix { n, text: string | null }`, owner only.
- `Recording.summary.sources?: { text: string; segs: number[] }[]`; numbers without text are dropped.
- `NoteMeta.heard?: { n: number; text: string }`. The host scans the `rec.json` files in memory.
- **Never put spoken text in `notes.db`:** agents are kept out of `recordings` (`policy.vault.ts:19`), not out of the notes folder. The server sets the search flag itself, only for the owner with privacy off, never from the query.

## (d) Tasks
After each: `bun test <its test files>` and `bunx tsc --noEmit`.

### Wave 1: step 0 first, then A, B and C together
**0. Contract**
- Files: `src/notes/notes.types.ts`, `src/host/host.types.ts` (:268), `src/web/lib/notes.client.ts` (`kind` in `listNotes`; new `addSpoken`), `test/web.notes.client.test.ts`.
- Split shared tests so B and C don't collide: the actions case of `test/web.notes.render.test.tsx` (:99) and the actions cases of `test/web.recording.test.tsx` (:206-209) go to `test/web.notes.open.test.tsx` (new). The list-row case (:218) goes to the render test.
- The host handler map fails the typecheck until A lands.

**A. Host and API**
- Files: `src/notes/notes.voice.ts` (new: add, read, ids), `notes.index.ts`, `notes.host.ts`, `src/server/notes.api.ts`, `src/server/notes.privacy.ts`, `src/control/ops.notes.ts` (`kind`, `by` on `notes.list`), `src/control/ops.catalog.ts`.
- Tests: `test/notes.voice.test.ts` (new), `notes.index`, `notes.api`, `notes.privacy`, `control.parity`. Cover each kind, facets under combined filters, trash and restore, agent 409, masked tags.

**B. List**
- `src/web/components/notes.filter.tsx` (new): kind chips, popover, active chips. Reuse `ui/popover.tsx`, `ui/scroll.fade.tsx`, `selected.style.ts`.
- `notes.group.tsx` (new): sticky, collapsible header. `PanelSection` stays as it is; other panels use it.
- `notes.list.tsx`, `notes.author.tsx` (drop `NoteAuthorFilter`), `src/web/lib/notes.view.ts` (`groupNotes(items, now, by)`, run before any cut), `notes.list.use.ts`.
- `src/web/pages/notes.page.tsx`: URL state for `kind`, `tag`, `q`; pass `useNoteQuickActions`, which brings Undo; the scope from the popover still decides where new notes go.
- `notes.float.tsx` (same filters), `workspace.dock.notes.tsx` (kind icon and length).
- The nav's `overflow-y-auto` (`notes.list.tsx:137`) breaks window-sticky headers. From `md` up give the pane a height; on phones drop the overflow and use `top-12`.
- Project facets use project keys and `WorkspaceRoot.id` may be a path: match as `projectParam` does (`tasks.api.ts:49`).
- Tests: `web.notes.view`, `web.notes.render`, `web.notes.author`, `web.dock.notes`, `web.notes.float.test.ts`, `web.notes.filter.test.tsx` (new).

**C. Open note**
- `src/web/components/notes.body.tsx` (new): player, tabs, editor, original text; used by `notes.pane.tsx` and `notes.float.note.tsx`. Keep the props of `NotesPane` and `FloatNote`, so B is not blocked.
- `recording.text.tsx` (new, moved out of `recording.panel.tsx`): search, copy, download, follow; also shows `note.spoken`.
- `recording.panel.tsx`: one-row player; "The full text is below" (:240-241) becomes "The original text is in its tab".
- `notes.actions.tsx`: Pin plus More, with `MenuRows` (`people.menu.tsx:12`) in two blocks.
- `notes.editor.tsx`, `notes.toolbar.tsx`, `notes.editor.css` (`min-height: var(--note-min-h, 40vh)`), `notes.editor.entry.ts` (new `insertText`).
- Mic: reuse `MicButton`. Insert the words, then `addSpoken`. If that fails, the words stay and he reads "The original could not be kept."
- `src/web/lib/notes.open.use.ts`: `keepRecording` (:32) must also keep `kind` and `spoken`, because save answers leave them out.
- Tests: `web.recording.test.tsx`, `web.notes.open.test.tsx`, `notes.editor.assets.test.ts`. Cover tabs, default tab, each text state, privacy, and Move to trash in its own block.

**D. Docs, after A-C:** `docs/notes.md`, `CHANGELOG.md`. Look at 1440, 1000 and 390 px in light and dark.

### Wave 2: E first, then F and G together
- **E. Host:** `notes.rec.types.ts`, `notes.rec.lines.ts`, `notes.rec.store.ts`, `notes.rec.summary.ts`, `notes.rec.host.ts`, `notes.types.ts`, `notes.host.ts`, `host.types.ts`, `recordings.api.ts`, `notes.api.ts`, `ops.catalog.ts`, `src/web/lib/rec.client.ts`. Tests: `notes.rec.*`, `recordings.api`, `notes.api`; prove that an agent query never reveals a spoken hit.
- **F. Open note:** `recording.text.tsx` (fix, original, undo), `notes.editor.entry.ts` and `notes.editor.tsx` (a small time button after a matching bullet, never saved into the markdown), `notes.body.tsx`, `notes.items.tsx` (Make all tasks), `notes.actions.use.ts`.
- **G. List:** `notes.list.tsx`, `notes.view.ts`, `notes.page.tsx` (`?at=<segment>` opens Original text there).

### Wave 3
Tag suggestions, reminders, related notes, Ask a manager. Plan them after he has used waves 1 and 2.

## (e) Risks and rollback
- **The panel starts showing recordings:** it must follow the same privacy rule, so C tests it there too.
- **The strip must not close** when focus moves to a tool or the link field: use focus-within on the wrapper.
- **`.voice` lies in the notes folder,** so agents can open it like the note itself. These are the owner's own words; recordings stay protected.
- **Not verified:** iPhone keyboard with the sticky strip, and `MicButton` inside the floating panel.
- **Rollback:** revert B and C, then A. Notes and recordings are untouched, leftover `.voice` files are harmless, and wave 2 fields are optional.

## Questions for the owner
1. A Telegram voice note that starts with "catat" or "note": save it directly as a Voice note instead of sending it to a manager? **Recommended: yes, in wave 3**, with the reply "Saved to Notes". Until then nothing changes.
2. Should old recordings get new summaries so their bullets can jump too? **Recommended: no.** Each costs one Claude call and may change text he knows; "Write the summary again" does it per note.