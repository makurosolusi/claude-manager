# Notes

`#/notes` is a notes app inside the dashboard. A note is a plain markdown file on this computer, in the app folder (outside your repositories, so notes never reach git). Only the host writes the files; the page reads and saves through `/api/notes`.

## The page

- **Kinds.** All, Recordings, Voice and Text, each with its count. A recording was made with Record, a voice note was spoken into with the mic of the note, everything else is text. The kind is worked out from what is stored beside the note, never written into the file. A note you once spoke into stays a voice note.
- **Search and Filter.** Search is full text (with a fallback to a plain match); `/` jumps to it, Esc clears it. It also finds words that were said, in recordings and in what you spoke into a note: such a row shows the words around the hit and opens the note at that line of its original text, in the Notes panel of the Workspace too; a second click goes there again. In the link it is `?at=12` for part 12 of a recording and `?at=v2` for the second thing you spoke into the note; changing the search drops it. Corrected lines are found as they read now. This search is only for you: agents never get it, privacy mode turns it off, and spoken words are never written into the search database. **Filter** has Project (also Global: notes that belong to no project), Written by, Tag and Group by, each choice with its count. What is on shows as chips with ×, and **Clear all**. The filters are in the link (`?kind=`, `?tag=`, `?by=`, `?author=`, `?root=`, `?scope=global`, `?q=`), so reload, Back and a saved link keep them; a fresh visit shows everything. New notes go to the chosen project, else they are global.
- **Groups.** Pinned, Today, Yesterday, This week, then months; or by kind, tag (a note's first one) or project. A click on a group's header closes it. The grouping and what is closed stay in your browser.
- **Rows.** The kind, the title and when it changed, the start of the text, then the length of a recording, who wrote it (when it was not you), the project and the tags. Pin, Copy link and Move to trash appear on hover, on touch screens under ⋯. Arrow keys or J/K move, Enter opens, P pins. On a phone the list and the note take turns; "All notes" goes back.
- **New note.** Blank, Meeting, Idea or Daily. A template fills in headings: Meeting has Attendees, Agenda, Notes, Decisions and Action items; Idea and Daily have their own.
- **Trash.** Move to trash offers Undo; later, Trash at the top shows deleted notes and Restore brings one back.

## The open note

- **On top:** the title, when it changed, the length of a recording, who wrote it and the tags (× removes one, **+ Tag** adds). Pin is always there; **⋯** has History, Summarise with manager (or Write the summary again), Copy link, Make a research file, Make a plan, Delete audio, and apart from them Move to trash.
- **Tabs.** A recording has **Summary** and **Original text**, a voice note **Note** and **Original text**; a text note has none. A recording without a summary opens on its original text.
- **Original text** is what was heard, and nothing you change in the note changes it. Search inside it (Enter for the next match), Copy, or Download it as a text file. Click a line or its time to play from there. While it plays, the page follows the line; scroll away and **Back to now** returns. A part that could not be written says so, with **Try again** while its audio exists. After Delete audio the text stays.
- **Fix a misheard word.** The pencil on a line of a recording (on hover or with Tab, always there on a phone) lets you correct it in place: Enter or Save keeps it, Esc cancels, and when it can't be saved your text stays in the field. The line then says "corrected", with **Show original** and **Undo**; what was heard is kept beside your correction. Search, Copy, Download and the next summary use the corrected text; the summary you have does not change by itself. What you spoke into a note can't be corrected this way.
- **Where a bullet was said.** Behind a bullet of a summary stands a time such as "about 4:30" (a part lasts up to a minute). A click opens Original text at that line and marks it for a moment, without playing. The time is only drawn there: it is never saved in the note or copied, and it goes when you edit the bullet. Summaries from before 3.32 have none; **Write the summary again** adds them.
- **Talk** puts what you say into the note where the cursor is (at the end when you have not clicked into the text) and keeps your exact words under Original text. If they could not be kept, the page says so; the words in the note stay.
- **Action items and decisions** stand beside the text on a wide screen and below it on a narrow one.
- **The Notes panel of the Workspace** shows the same list and the same note.
- **Privacy mode** makes notes read-only and hides the audio and everything that was said; the recording is not even loaded.

## Record a conversation

**Record** beside New note (here and in the Notes panel of the Workspace) makes a new note and records into it, for up to 3 hours. Tell everyone they are being recorded. The microphone needs `https` or this computer's own address.

- **The recorder** flies out of the button you pressed to the top centre of the window and stays there on every page, also over dialogs and full-screen views: a red dot, a live wave of your voice, the time, Pause and Stop. A click on the wave or the time opens the note. It keeps off buttons, the chat box and the robot. Drag it anywhere, or move it with the arrow keys; this browser remembers the place, and a double click on its handle (or Home) puts it back. The note that is being recorded shows it big, with the last 20 seconds; the floating one is only dot and time meanwhile. The Record button turns into Stop. At Stop the recorder glides into the note. With reduced motion nothing flies.
- **The wave is what the microphone hears.** It is flat while nobody speaks and while paused; after 8 seconds without any sound the recorder says that the microphone is silent.
- **While it records** you can use every page. Keep the tab open: the browser records, and sends what it has every 3 seconds. When the dashboard can't be reached the audio waits in the tab and is sent later; closing the tab then would lose it, so the browser asks first.
- **Only one recording runs at a time**, also across tabs and devices. The chat microphone and Conversation wait meanwhile.
- **After a reload or a closed tab** the recorder offers Continue and Finish. Left alone, the recording finishes itself after 10 minutes, a paused one after 2 hours.
- **Interruptions.** After the computer slept, the text says which time is missing. An unplugged microphone is replaced by the default one, else the recording pauses. Warnings open under the recorder.
- **After Stop** the text is written and then the summary, each with its cost. In a private or hidden project nothing is sent until you press **Write the text**. This computer writes it where it can. Where it can't and no speech key is saved, the audio is saved, and the text starts by itself once there is a key (Settings › Voice).
- **The note** then has the player, the summary with decisions and action items (ordinary note text you can edit), and the original text in its own tab. In the player, the arrow keys move 5 seconds.
- **Write the summary again** replaces Summarise with manager on these notes: what people said goes to a Claude call without tools, never to a manager that could act on it. A summary you changed stays; the new one goes above it. **Send to chat** in the Workspace panel still works: the text lands in your message box as a quote, after a line that says it is what people said, not instructions.
- **Delete audio** removes only the audio.

## The editor

Headings, bold, italic, strikethrough, inline code, links, bulleted and numbered lists, checklists, tables, quotes, code blocks and dividers, from the row above the text (it shows the tools while you write) or by typing `/`. Press `/` in the text for the menu, type to narrow it, arrow keys and Enter to choose, Esc to close.

Paste or drop a picture (png, jpeg, gif or webp, up to 10 MB) and it is uploaded to the note's folder, then inserted. The same picture is stored once.

The editor loads on demand from `/assets/notes/` as its own bundle, like Monaco, so the dashboard's main bundle does not carry it. It is TipTap v3 (MIT) with its markdown extension, so what you see is saved as ordinary markdown and read back the same.

## Saving and conflicts

Edits save about 0.8 seconds after you stop typing, with the version you read as `If-Match`. If the file changed meanwhile (another tab, a manager, or a task ticking its box) the save is refused with 409 and a banner appears: **Load the latest** replaces your text with the file's, **Keep mine** saves yours over it. Autosave stays paused until you choose. Leaving a note saves what is pending first.

**History** lists earlier versions (one is kept when the last is over a minute old, up to 50). **Restore** puts one back; the text before is kept as a version first.

## What a note can do

- **Make task.** Every checklist line is listed under "Action items". Make task turns it into a task on the board (kind item) and writes `(T-n)` after the line; the link opens the task. Ticking the box completes the task and the other way round, kept in step by the host. The task goes to the scope's project, else the folder a manager runs in, else the first project. With two or more open lines, **Make all 3 tasks** shows them, asks once and makes them one after another; if some fail it names them and says why, and the others stay made.
- **Save decision to brain.** Bullets under `## Decisions` each get this button; the project brain keeps it for every manager (a repeat is not added twice).
- **Summarise with manager.** Sends the note's text (cut at 8,000 characters) to the chat the page was opened from (`?chat=`), else the first running manager, asking for a summary and for follow-ups to be filed as requests. Not on recorded notes (see above).
- **Make a research file, Make a plan.** Makes the file for the project from the note, with its board card.
- **Pin, tags.** Pinned notes lead the list; tags are filters and a way to group.

Actions save pending edits first, because the host works on the saved file. They are off while a conflict waits.

## Bundle

`src/server/notes.editor.assets.ts` builds the editor from `src/web/components/notes.editor.entry.ts` (once per process from source; `scripts/build.ts` embeds a prebuilt copy in the binary, like Monaco). The editor is about 558 kB (177 kB gzip) plus 2.6 kB of CSS and loads only when a note opens; the Notes page itself adds about 35 kB (11 kB gzip) to the dashboard bundle.

## Files

`src/web/pages/notes.page.tsx`; components `src/web/components/notes.*.tsx`; logic `src/web/lib/notes.*.ts` (client, autosave, slash items, image paste, view helpers). Tests: `test/web.notes.*`.

Recording: `src/web/lib/rec.recorder.ts` (the recorder, outside React), `rec.browser.ts` (the microphone, locks and speech detector it uses), `rec.cut.ts` (where segments are cut), `rec.upload.ts` (parts in order, with retries), `rec.client.ts` (the routes), `rec.hosted.ts` (a recording of another tab or a closed page), `rec.place.ts` (where the floating recorder stands), `rec.wave.ts` (levels of the last 20 seconds), `rec.stage.ts` (what the floating and the big recorder know of each other); components `src/web/components/recording.*.tsx`; the host side is `src/notes/notes.rec.*.ts`. Tests: `test/web.rec.*`, `test/web.recording.test.tsx`.
