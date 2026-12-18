# Notes

`#/notes` is a notes app inside the dashboard. A note is a plain markdown file on this computer, in the app folder (outside your repositories, so notes never reach git). Only the host writes the files; the page reads and saves through `/api/notes`.

## The page

- **Scope.** The picker at the top shows All notes, Global (notes that belong to no project) or one project. New notes go to the chosen scope; under All notes they are global. `?root=<project>`, `?scope=global`, `?id=<note>` and `?trash=1` are in the link.
- **List.** Search (full text, with a fallback to a plain match), tag chips, pinned notes first, then the most recently changed. Each row shows when it changed and when it was created. On a phone the list and the note take turns; "All notes" goes back.
- **New note.** Blank, Meeting, Idea or Daily. A template fills in headings: Meeting has Attendees, Agenda, Notes, Decisions and Action items; Idea and Daily have their own.
- **Trash.** Delete moves a note to the trash; Restore there brings it back.

## The editor

Headings, bold, italic, strikethrough, inline code, links, bulleted and numbered lists, checklists, tables, quotes, code blocks and dividers, from the toolbar or by typing `/`. Press `/` in the text for the menu, type to narrow it, arrow keys and Enter to choose, Esc to close.

Paste or drop a picture (png, jpeg, gif or webp, up to 10 MB) and it is uploaded to the note's folder, then inserted. The same picture is stored once.

The editor loads on demand from `/assets/notes/` as its own bundle, like Monaco, so the dashboard's main bundle does not carry it. It is TipTap v3 (MIT) with its markdown extension, so what you see is saved as ordinary markdown and read back the same.

## Saving and conflicts

Edits save about 0.8 seconds after you stop typing, with the version you read as `If-Match`. If the file changed meanwhile (another tab, a manager, or a task ticking its box) the save is refused with 409 and a banner appears: **Load the latest** replaces your text with the file's, **Keep mine** saves yours over it. Autosave stays paused until you choose. Leaving a note saves what is pending first.

**History** lists earlier versions (one is kept when the last is over a minute old, up to 50). **Restore** puts one back; the text before is kept as a version first.

## What a note can do

- **Make task.** Every checklist line is listed under "Action items". Make task turns it into a task on the board (kind item) and writes `(T-n)` after the line; the link opens the task. Ticking the box completes the task and the other way round, kept in step by the host. The task goes to the scope's project, else the folder a manager runs in, else the first project.
- **Save decision to brain.** Bullets under `## Decisions` each get this button; the project brain keeps it for every manager (a repeat is not added twice).
- **Summarise with manager.** Sends the note's text (cut at 8,000 characters) to the chat the page was opened from (`?chat=`), else the first running manager, asking for a summary and for follow-ups to be filed as requests.
- **Promote.** Makes a research or plan file for the project from the note, with its board card.
- **Pin, tags.** Pinned notes lead the list; tags are typed as `#word` and used by the chips.

Actions save pending edits first, because the host works on the saved file. They are off while a conflict waits.

## Bundle

`src/server/notes.editor.assets.ts` builds the editor from `src/web/components/notes.editor.entry.ts` (once per process from source; `scripts/build.ts` embeds a prebuilt copy in the binary, like Monaco). The editor is about 558 kB (177 kB gzip) plus 2.6 kB of CSS and loads only when a note opens; the Notes page itself adds about 35 kB (11 kB gzip) to the dashboard bundle.

## Files

`src/web/pages/notes.page.tsx`; components `src/web/components/notes.*.tsx`; logic `src/web/lib/notes.*.ts` (client, autosave, slash items, image paste, view helpers). Tests: `test/web.notes.*`.
