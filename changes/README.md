# Changelog fragments

Every branch with a user-facing change adds one file here: `changes/<slug>.<category>.md`, holding one line in plain user words. At release, `scripts/release.ts` folds the lines into `CHANGELOG.md` and deletes the files. The full format is in [docs/whatsnew.md](../docs/whatsnew.md).

- `<slug>`: 3-60 lowercase letters, digits or dashes, unique (for example the branch name).
- `<category>`: `new`, `improved`, `fixed` or `breaking`.

Examples:

`changes/tasks-board.new.md`

```markdown
**Tasks board.** See every job on a board and drag cards to change their status. [Open Tasks](#/tasks) <!-- highlight -->
```

`changes/sidebar-order.fixed.md`

```markdown
**Sidebar rows stay where you put them.** Chats no longer jump when one gets busy.
```

`changes/env-tokens.breaking.md`

```markdown
**Shell tokens are no longer used.** Add the token as a connection in Settings › Claude instead.
```

An internal-only branch (no change users notice) adds no fragment; give one of its commits the trailer `Changelog: none` instead.
