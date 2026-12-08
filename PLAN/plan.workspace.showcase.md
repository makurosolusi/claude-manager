# Spec: Workspace leads with the manager, agents, bots and divisions

Owner, 2026-12-05, with a screenshot of the Workspace new-chat screen:
> "I want to put the function and features of the manager, agents, bots and divisions front and centre; the UI, UX, detailing and flow aren't industry standard, and aren't attractive, interactive or intuitive enough."

## What the screenshot shows (and why it falls short)
- The empty state is a generic claude.ai clone: "Good afternoon. What can I help with?", "Ask Claude about zoomin", and three generic chips.
- The team ("Frontend") is a tiny chip in the composer. Nothing says who the manager is, which bots are on the team, what they're good at, or what happens when you send.
- The rail's bottom reads "Custom connection" (jargon). Recents shows truncated, duplicated titles.

## Target
1. **A "Your team" hero on the new-chat screen**, above or beside the composer, for the selected team:
   - The manager's face, large, with name, role and one line of what it does: "Plans the work, hands it to the team, checks the result."
   - The bots as a face row, each with name, role and model tier. Hovering a bot shows its "good for" line. Clicking one opens a small card with an "Ask <bot> directly" action.
   - Live state: who is busy in other chats right now (pulse), plus today's spend for this team.
   - A team switcher as large cards: Default, each division, "Plain Claude (no team)". Each card shows its manager face, bot count and purpose. It replaces the small chip, which stays as a compact form once a chat has started.
2. **Starter suggestions that showcase delegation, tied to the team and project.** Examples: "Plan and build a feature (manager splits it across coder + tester)", "Review the last changes (reviewer)", "Find why X fails (debugger)". Each shows the faces that would take part. Generate them from the team's roles; no hardcoded list per project.
3. **A "How it works" strip**, one line and dismissible: You → Manager plans → Bots work in parallel → Manager checks → You review. Link it to docs.
4. **Composer:**
   - The placeholder names the manager: "Tell Max what you need…" instead of "Ask Claude about zoomin".
   - The send button reads "Send to team" when a team is active.
   - Model and mode chips keep their short labels.
5. **During a chat** (builds on plan.workspace.team.md): keep the delegation cards and team badge, and make sure the faces and motion are consistent with the hero.
6. **Rail:**
   - Recents rows show the team face (manager avatar) for chats run by a team.
   - Duplicate titles get a disambiguating time.
   - Replace "Custom connection" with plain status: "Claude connected · via custom endpoint", with a tooltip and a link to Settings › Claude Code.
7. **Quality:**
   - Dark and light, 390 px (the hero collapses to a compact team bar).
   - Reduced motion respected, keyboard and ARIA.
   - Uses the bot face kit and the components already in the repo.
   - No new dependency. English copy. Components ≤300 lines.

## Out of scope
The other pages (an audit of those is running). The server only changes if the hero needs data it can't already get from the managers, agents and divisions APIs.

## Acceptance
- Screenshots: the hero with Default and with a division, the switcher, starters, an active chat, the rail, at 1440 dark and light and at 390.
- Full `bun test` 0 fail, `tsc` clean.
- Review, then merge and install locally. No release.
