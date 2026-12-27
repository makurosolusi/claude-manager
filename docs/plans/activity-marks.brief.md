# Common rules for the coders of round 2, step 3 (T-1914)
Read first: `docs/plans/activity-marks.md` from "Round 2" to the end. Your area is one lettered table of step 2 there.

**Start.** You work in your own git worktree: `git checkout -b <branch of your brief> main`, then `bun install --frozen-lockfile`.

**How a still icon is drawn.** `import { Timer } from "lucide-react"`, then before the title text:
`<Timer aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />` (`size-4` beside a `text-sm` title). The heading becomes
`flex items-center gap-1.5` when it is not a flex row yet. A title that is cut keeps `min-w-0 truncate` on its own span. The row must
not get taller and the accessible name of the heading must not change.

**How movement is drawn.** `import { ActMark } from "@/components/act.mark.tsx"`, then `<ActMark act="write" />` in the very place of the
icon, only while it works: `{busy ? <ActMark act="write" /> : <Save aria-hidden className="size-3.5" />}`. Default size 14. In another
colour: `className="text-tone-danger-fg"` or `className="text-current"`. When no words stand beside it: `alone`. The acts and what they
mean are in `src/web/lib/act.ts`; do not add acts, pictures or CSS.

**When you replace a dot**, keep its spoken label (`role="img" aria-label=…` or a `sr-only` text) and its tone
(`TONE_CLASSES[tone].text` from `@/lib/color.tokens.ts`).

**Don't.** No new colours, frames, sizes or words (except where the table gives words). No second sign beside the first. No change in what
a part does. Nothing outside your own files: if a part needs another file, write it in your report. If a part turns out to have a fitting
icon already, or its row already shows the same icon, leave it and say so.

**Edit with the Edit and Write tools only**, never with a shell script, `sed` or a heredoc: that is refused.

**Tests.** Extend the test file that covers the part (find it with `grep -l <component> test/web*.test.ts*`), one check per kind of change:
the icon is there (`lucide-timer` in the markup), the movement is there while busy (`data-act="write"`) and gone after. Snapshots or
counts that break because of the new icon: update them, never delete a check. Run only files you touched or that import your components:
`CM_ALLOW_BUN_MISMATCH=1 TMPDIR=/tmp/cmt bun test <files by name>` (no globs, at most 60 files). Then `bun x tsc --noEmit` and
`CM_ALLOW_BUN_MISMATCH=1 TMPDIR=/tmp/cmt bun test test/web.budget.test.ts test/web.calm.surfaces.test.ts test/web.color.test.ts`.
On main today only "no new frames around content" fails (area A repairs it); anything else red is yours.

**Finish.** One plain line in `changes/<your branch slug>.improved.md`; `bun scripts/check.changes.ts`; commit on your branch with the
message `feat(web): … (T-1914)` and the last line `Co-Authored-By: Claude Code <noreply@anthropic.com>`. Never push or merge.
