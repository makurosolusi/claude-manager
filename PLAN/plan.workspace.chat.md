# Spec: the active chat shows off the manager, division, bots and agents

Owner, 2026-12-05, with a screenshot of a running chat:
> "Show off the strengths of the manager, division, bot and agent features after a chat starts too. The UI, UX, detailing and flow aren't industry standard, and they aren't attractive, interactive, intuitive or imaginative enough."

This builds on `plan.workspace.team.md` (team badge, delegation cards, context meter) and `plan.workspace.showcase.md` (new-chat hero).

## Problems in the screenshot
1. The reply is anonymous: a plain block of text with no face, no name, no role, and no line saying who answered. Readers can't tell whether the manager answered itself or delegated.
2. The labels contradict each other: the header badge says "Default · 10 bots", the composer chip says "Manager", and the placeholder says "Reply to Default".
3. While the team is working, nothing visible happens: no plan, no bots in motion, no progress.
4. The `@bunfig.toml` mention appears as raw text in the user bubble and in the title. It should be a file chip.
5. Markdown bug: inline code inside bold list items renders the literal backticks (`` `[serve.static] plugins …` ``).
6. Replies have no metadata or actions: no model, duration, cost or tools used, and no copy/retry/branch.
7. "Load earlier" floats as a bare text button.

## Target
1. **Message identity.**
   - Each assistant turn shows the speaker's face and name, e.g. "**Max** · Manager · Default", in one consistent persona everywhere (the same names as the hero).
   - When a bot did the work, the turn says "Max delegated to **Cody** (coder) and **Tess** (tester)" with their faces.
2. **Live team activity strip** above the composer while a turn runs:
   - the manager's state ("Planning…", "Waiting on 2 bots", "Checking results");
   - each active bot's face with a working pulse, its current step in plain words, and elapsed time.
   - Click a bot to jump to its delegation card.
   - When the turn ends, the strip collapses into a one-line summary: "3 bots · 4m 12s · $0.38".
3. **Plan card.** When the manager produces a plan or to-do list (TodoWrite or task tools), render it as a live checklist card with an owner face per item and a status per item, updated as the work progresses.
4. **Delegation cards** (already exist): make them richer.
   - Show the bot's face, task and status, the files it touched (from the Changes data), and its cost and duration.
   - Expand to see the bot's own steps.
   - Show a "Result" summary when it finishes.
5. **Consistent team header.** Show one team control in the header: the face stack, "Default · Max + 10 bots", and the context ring with cost.
   - Remove the duplicate "Manager" chip from the composer once a chat has started. Switching team mid-chat isn't supported, so the chip just repeats the header.
   - Placeholder: "Reply to Max…".
6. **Mentions.** `@path` mentions render as file chips in the user bubble and in the chat title. Clicking a chip opens the file in the editor.
7. **Reply footer.** Each reply ends with a footer: model, duration, tokens/cost, and the tools used, as compact icons. Actions: Copy, Retry (last turn), "Ask a bot to follow up…", and Open changes.
8. **Markdown.** Fix the inline code inside bold/strong and list items. Check the safe Markdown renderer against the common GFM cases: nested inline code, links in code, tables, task lists. Code blocks need a copy button and a language label.
9. **Imaginative touches** (tasteful, small, reduced-motion aware):
   - the manager's face reacts subtly to its state (thinking, delegating, done);
   - completed delegations get a small "✓ handed back" moment;
   - an end-of-turn "team recap" chip ("Cody wrote 2 files · Tess ran 14 tests ✓").
10. **Polish.**
    - "Load earlier" becomes a subtle divider button.
    - Spacing and type follow the redesign scale.
    - Dark and light; 390 px, where the strip collapses to a face stack and the cards go full width.
    - Keyboard and ARIA, including live-region announcements for status changes.

## Constraints
- Use only data the host already streams (stream-json events, workers API, changes, usage). The server changes only if something is truly missing, with no N+1.
- Personas come from one shared helper. The audit found the same bot named differently across pages, and the fix starts here.
- No new dependency. Components ≤300 lines. English.

## Acceptance
- Screenshots:
  - a turn answered by the manager alone;
  - a delegated turn with 2 bots working, the plan card and the live strip;
  - a finished turn with the recap and footer;
  - mention chips, the fixed Markdown, at 1440 dark and light and at 390.
- Full `bun test` 0 fail, `tsc` clean, then review. No release.
