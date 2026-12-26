# What's new: changelog fragments

The dashboard's What's new page and `claude-manager whatsnew` show the release notes of the running build. They come from one source: `CHANGELOG.md` plus the fragments in `changes/`.

## Add a fragment with every user-facing change

Each branch that changes what users get adds one file:

```
changes/<slug>.<category>.md
```

- `<slug>`: 3-60 lowercase letters, digits or dashes. Use something unique, such as the branch name. Each branch adds its own file, so merges never conflict.
- `<category>`: `new`, `improved`, `fixed` or `breaking`. It sets the chip on the page.
- The file holds exactly one non-empty line: a CHANGELOG bullet without the leading `- `.

Write the line in plain user words: what you get and where to find it.

```markdown
**Tasks board.** See every job on a board and drag cards to change their status. [Open Tasks](#/tasks) <!-- highlight -->
```

- `**Lead.** rest`: the bold lead is the title, the rest is the body. Without bold, the first sentence is the title.
- `[Open Tasks](#/tasks)`: a link whose target starts with `#/` stays where you wrote it, as a link to that dashboard page. Write it as part of a sentence or after it.
- `<!-- highlight -->`: pins the item on top of its release with a Try it button (which uses the first jump link). Only the first 3 highlights of a release are pinned.
- `![alt](docs/whatsnew/board.png)`: an optional screenshot. Put the file in `docs/whatsnew/`; one image may be at most 200 KB, all images together at most 2 MB, or the build fails.
- Never edit `CHANGELOG.md` for a new change; the release does that.

An internal-only branch (tests, refactors, tooling) adds no fragment. Give one of its commits the trailer:

```
Changelog: none
```

## Check before merging

```bash
bun scripts/check.changes.ts          # compares with main
bun scripts/check.changes.ts develop  # or another base
```

It exits 1 when the branch changes a file under `src/` (tests excluded) without adding a fragment, editing `CHANGELOG.md` or carrying the `Changelog: none` trailer. A test also checks that every file in `changes/` is a well-formed one-line fragment.

## At release

`bun scripts/release.ts <version>` folds the fragments into `## [Unreleased]` of `CHANGELOG.md` (new under Added, improved under Changed, fixed under Fixed, breaking under Changed with a `**Breaking:**` prefix), deletes them, and then dates the section as the new version. Text already in `## [Unreleased]` stays and is read the same way.

## How the notes reach users

- `bun run build` writes `dist/.build/whatsnew/notes.json` (and the images) and embeds it in the binary. Unreleased items carry the build date. A build keeps the newest 30 releases.
- A source run (`bun src/cli.ts`) parses `CHANGELOG.md` and `changes/` once when it starts.
- Each dashboard, a remote's too, serves the notes of its own binary at `GET /api/whatsnew` and keeps its own seen state in `whatsnew-seen.json` in the app folder.
- `claude-manager whatsnew` prints the latest release plus Unreleased; `--since <version>` prints every change after that version. It only reads.
