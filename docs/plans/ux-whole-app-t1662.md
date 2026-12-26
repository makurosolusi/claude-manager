# The whole app to production standard: order of work (T-1662)

Based on `ux-audit-t1662.md` (37 screens looked at on 2026-12-26). The manager opened the worst six pictures and found the claims true.

## What is wrong, in one line

The app **reports** and leaves the judging, and the fixing, to the owner. Colours and spacing are the smaller part.

## The pattern every page follows

Proven on Machine and Browser, now on the Overview:

1. **A verdict first**: one sentence that judges ("Over your daily limit, Archie is the cause"). Only from data we have; not known is said as not known.
2. **What is worth doing**, at most three, each with one button that does it and Undo where it can be undone.
3. **The things themselves**, most relevant first, one row shape: name, one meta line, state, one button, "⋯".
4. **Numbers last**, and only those that answer a question. No tile of zeros.

Words: names, never ids, keys, env names or commands to type. Loading, empty, error and success are all designed states.
Motion only to show what changed, off with `prefers-reduced-motion`.

## Limits

- Nothing he can see disappears. Moving a thing keeps its old address and all its facts, and the report names it.
- No new setting to get the better behaviour. No new widget he did not ask for.
- A page is done when it was looked at on a screen at 390 and 1440 px, light and dark, plus its empty and error state.
- One shared part replaces the old ones where a page is touched; no sweep only for looks.
- Indonesian for new words only; no translation campaign.

## Rounds

| Round | What | Why here |
|---|---|---|
| 0 | Machine, Browser, Overview; two bugs (What's new drops linked words, Usage scrolls sideways on a phone) | Under way; sets the pattern |
| 1 | Shared parts: one page header with one tab level, one fact tile, one notice bar (one sentence, one button), one select, one way to name managers, projects, sessions and jobs | Every page wins at once, and later rounds get cheaper |
| 2 | What he opens daily: Central ("Today"), Managers (with what Work overview knows), Tasks drawer and "Nobody was told", Live sessions and session detail (start fresh with a summary) | Most used, and where work gets stuck |
| 3 | Insight: Usage and Budget (judged against the limit, with the cause), Activity as a digest, What's new, Jobs (last result, next run, Run now, Resume) | Turns numbers into answers |
| 4 | The rest: Agents, Divisions, Roles, Tools, Bot faces, Hire, Memory, Brain, Notes, Projects, Remotes, Protection, Settings, Claude Code, Inbox, Telegram | Opened seldom, small steps each |

Each round ends with pictures for the owner. Every round is usable on its own, so he can install after any of them.

What the owner must do: nothing, except say yes to an install.

## Decisions

- Costs shown under a subscription are estimates, so Usage must not say "you overspent" where no limit applies: the verdict compares only with a limit that is really set.
- "Work overview" stays reachable under its address and as a tab until Managers shows all of its facts.
- A sign-in dialog over the whole first screen becomes a step at the composer (Round 2, with Central).
- Not taken over from the audit: "What's new shows the latest release only". Older releases stay, folded.
