# T-1045-ideas: main-screen patterns for supervising AI agents

Accessed: 2026-12-23 (all links). Scope: ideas for the local /workspace page.

## How to read this
Evidence level:
- **A** = official page opened and read (through the fetch tool's summary of it).
- **B** = official domain, but only seen in a search-result summary.
- **C** = third-party report, forum, blog, or mirror.
- **?** = unclear or conflicting.

"Why" text marked (src) is stated by the source. Text marked (inf) is my inference.
"Date" is the page or entry date; "undated" means the page shows none.

## Research question
What do leading products do on the screen where one person supervises AI agents: attention order, away summaries, approvals, progress, review, undo, noise, cost, mobile?

## Patterns

### A. Who needs me (attention and triage)
| # | Product | What it does | Why it works | Link | Date | Level |
|---|---|---|---|---|---|---|
|1|Claude Code agent view|Groups sessions, needing-you on top: Pinned, Ready for review, Needs input, Working, Completed (finished, failed, stopped)|Action first (inf)|https://code.claude.com/docs/en/agent-view|undated|A|
|2|Claude Code agent view|One-line summary per row; refreshes at most every 15 s while working; a blocked row shows the question it asks|Know state without opening (inf)|same|undated|A|
|3|Claude Code agent view|Space opens a "peek" panel (question, result, or status) and you can reply there; permission dialogs still need attaching|No context switch (inf)|same|undated|A|
|4|Claude Code agent view|Notifies when a session starts needing input, finishes, or fails; scheduled runs notify only when input is needed; tab title shows "2 awaiting input"|Fewer pings (inf)|same|undated|A|
|5|Linear inbox|Priority tab separates what needs attention from what can wait|Split urgent from the rest (src)|https://linear.app/changelog|2026-09-03|A|
|6|Linear Workbench|One home for local and cloud agents, shows which need attention; opt-in beta per search|(inf)|https://linear.app/changelog|2026-12-17|A (beta: B)|
|7|Linear Workbench|Snooze a chat "Until attention is needed"|Hide without losing (inf)|https://linear.app/docs/workbench|undated|A|
|8|Codex Scheduled|Scheduled results with findings land in "Scheduled", which acts as an inbox, with an unread dot when a run needs you|One place for background results (inf)|https://learn.chatgpt.com/docs/automations|undated|A|
|9|Codex automations|Runs with nothing to report are archived automatically|No empty noise (inf)|https://doc.jarvisuni.com/openai/codex/app/automations|undated|C (mirror)|
|10|Devin|A "Needs you" card naming several PRs gets one "Merge all" action|Batch decisions (inf)|https://docs.devin.ai/release-notes/2026|2026-12-11|A|
|11|Devin|Several same-kind requests (credentials, approvals, network) merge into one card|Fewer prompts (inf)|same|2026-11-12|A|
|12|WhatsApp|Filter: unread group chats where you were mentioned or replied to|Catch up on what concerns you first (src)|https://blog.whatsapp.com/never-miss-what-matters-in-your-group-chats|2026-10-29|A|
|13|Superhuman|Split inbox (VIP, team, newsletters, custom rules); Cmd+K adds a thread to a split|Low-value items leave the main view (src, blog/reviews)|https://help.superhuman.com/hc/en-us/articles/46005636204941-Custom-Split-Inbox|undated|B/C|
|14|Antigravity|An "Inbox mode" (needs-attention / Resolved) is reported as in development; an earlier Inbox was removed around Feb 2026 per users|Not shipped; do not copy as proven|https://www.testingcatalog.com/google-prepares-new-inbox-mode-for-antigravity-sidebar/ and https://discuss.ai.google.dev/t/did-they-remove-the-inbox-in-agent-manager/126943|2026-11-23|?|

### B. While you were away
| # | Product | What it does | Why it works | Link | Date | Level |
|---|---|---|---|---|---|---|
|15|Claude Code|Automatic one-line recap when you return (3+ minutes, terminal unfocused, 3+ turns, never twice in a row, max 400 chars); `/recap` on demand|Ready when you switch back (src)|https://code.claude.com/docs/en/interactive-mode|undated|A|
|16|Slack AI|Daily recap of channels you pick; catch up on unread, past 7 days, or a date range|Digest instead of scrolling (src)|https://slack.com/blog/news/slack-ai-has-arrived|older page, date not confirmed|B|
|17|WhatsApp|Optional private AI summary of unread messages; off by default; Indonesian is supported|Opt-in, private (src)|https://faq.whatsapp.com/9004571389643912/|undated (help page)|B|
|18|Superhuman|One-line summary above every conversation|(inf)|https://blog.superhuman.com/using-ai-to-manage-emails/|undated|B|

### C. Progress, detail on demand
| # | Product | What it does | Why it works | Link | Date | Level |
|---|---|---|---|---|---|---|
|19|Claude Code desktop|Transcript views: Normal (tool calls folded), Thinking, Verbose. The April article also listed "Summary"; current docs say it was removed|Control how much detail you see (src)|https://code.claude.com/docs/en/desktop|undated|A|
|20|Claude Code desktop|Session details cards beside chat: Environment, Changes (PRs with CI status), Context|(inf)|same|undated|A|
|21|Claude Code desktop|Tasks pane lists background work: subagents, shell commands, workflows; shown once there is some|Appears only when relevant (inf)|same|undated|A|
|22|Claude Code desktop|Side chat (Cmd+;) asks about a session without adding to the main thread|Does not derail the task (src)|https://claude.com/resources/articles/claude-code-desktop-redesign|2026-04-14|A|
|23|Claude Code desktop|Sidebar filters by status/project/environment; merged or closed PR sessions auto-archive|Sidebar stays on what is live (src)|same|2026-04-14|A|
|24|Devin|Repeated Activity rows fold into one counted row; working updates fold into one group; long errors become short labels|Less noise (inf)|https://docs.devin.ai/release-notes/2026|2026-12-02, 12-09, 12-14|A|
|25|Devin|Approval, automation, MCP, PR and scan cards share one compact layout|Consistency (inf)|same|2026-12-14|A|
|26|Claude Cowork|Progress indicators show each step; you can redirect mid-task|Steer early (inf)|https://support.claude.com/en/articles/13345190-get-started-with-claude-cowork|undated|B|
|27|Cursor|Voice chat in Agents Window; agent gives short progress notes and a brief final answer; iOS Lock Screen Live Activity|Hands-free follow-up (inf). Novelty, value unproven|https://cursor.com/changelog|2026-11-06|A|
|28|Zed|Threads Sidebar groups threads by project; quick stop, archive, start|Threads became the main navigation (src)|https://zed.dev/blog/parallel-agents|2026-04-22|A|
|29|Factory Missions|Approve a plan, then a Mission Control view shows progress by feature and milestone; pause and redirect the orchestrator|Long work stays inspectable (inf). "Multi-day" claims are vendor hype until tested|https://docs.factory.com/missions/running-app|undated|B|

### D. Review, proof, trust, undo
| # | Product | What it does | Why it works | Link | Date | Level |
|---|---|---|---|---|---|---|
|30|Devin|Finished artifacts (PRs, previews) sit in a rail beside the chat instead of opening as tabs|Results not buried (inf)|https://docs.devin.ai/release-notes/2026|2026-11-13|A|
|31|Devin|Screenshot filmstrip on the computer timeline|See what happened (inf)|same|2026-12-16|A|
|32|Cursor 3|Cloud agents produce demos and screenshots for verification; agents from mobile, Slack, GitHub, Linear in one sidebar|Verify without reading code (src)|https://cursor.com/blog/cursor-3|2026-04-02|A|
|33|Antigravity|Comment on plan text; comments show as a chip above the message box; then Proceed|Correct before work starts (inf)|https://antigravity.google/docs/artifact-review/|undated|B|
|34|GitHub Agent HQ mission control|Assign, steer, track several agents from any device; one-click merge-conflict resolution|Single command center (src)|https://blog.github.com/news-insights/company-news/welcome-home-agents/|2025-10-28 (old)|A|
|35|Linear automations|Dry run before real changes, plus run history summaries|Test safely (src)|https://linear.app/changelog|2026-12-03|A|
|36|Claude Code checkpoints|Rewind menu: restore code and conversation, only conversation, or only code. Limits are stated: shell-only and most subagent edits are not tracked|Undo with honest limits (src)|https://code.claude.com/docs/en/checkpointing|undated|A|
|37|Claude Cowork|Asks before permanently deleting files in connected folders (with stated exceptions)|Gate irreversible steps (inf)|https://claude.com/docs/cowork/safety|undated|B|
|38|Notion Custom Agents|Every run logged (trigger, actions, errors); changes visible and reversible|Audit and undo (src)|https://www.notion.com/releases/2026-02-24|2026-02-24|B|
|39|Devin|"Finished" status; "Mark done" with a "Mark not done" banner; sleeping session wakes on click|Reversible closing (inf)|https://docs.devin.ai/release-notes/2026|2026-12-02, 12-16|A|

### E. Cost, limits, commands, automation
| # | Product | What it does | Why it works | Link | Date | Level |
|---|---|---|---|---|---|---|
|40|Claude Code desktop|Context meter and usage ring under the prompt|Cost visible before surprise (inf)|https://code.claude.com/docs/en/desktop|undated|A|
|41|Claude Code CLI|At a usage limit it waits, shows the reset time, continues by itself (cancel with Esc); stops after 3 auto-continues|No lost work, bounded (inf)|https://code.claude.com/docs/en/interactive-mode|undated|A|
|42|Conductor|"Auto-resume for Claude Code and Codex" after limits reset|Same|https://www.conductor.build/changelog|2026-11-23|A (title only; detail B)|
|43|Linear|Command menu with fuzzy search; exact command matches rank above items|Fast, predictable (inf)|https://linear.app/changelog|2026-09-03, 11-12|A|
|44|Raycast|Action panel holds secondary actions; Raycast Agents (v2.18) is a separate app: new worktree per task, then review changes|Progressive disclosure (inf)|https://www.raycast.com/changelog|2026-12-18 (v2.18)|B|
|45|Warp|Notifications when agents finish or are blocked, desktop alerts when away, inbox for missed ones|Catch-up list (inf)|https://x.com/warpdotdev/status/2044778956897878306|2026-04 (approx.)|C|
|46|Cursor|Multiplayer: agent asks the right person in a thread and tells the channel what it waits on|Visible blocker (inf). Team feature, low relevance|https://cursor.com/changelog|2026-12-07|A|

### F. UX sources
| # | Source | Guidance | Link | Date | Level |
|---|---|---|---|---|---|
|47|NN/g|Progressive disclosure: show core options first, the rest on request; improves learnability, efficiency, error rate|https://www.nngroup.com/articles/progressive-disclosure/|2006-12-03 (old)|A|
|48|NN/g|Empty states: state the system status, teach the feature, give a direct next action|https://www.nngroup.com/articles/empty-state-interface-design/|2021-09-19|A|
|49|NN/g|Undo must be visible; a toast that vanishes in seconds is easy to miss|https://www.nngroup.com/articles/user-control-and-freedom/|undated in results|B|
|50|Amber Case|Calm technology: smallest possible attention; use the periphery; work when it fails|https://caseorganic.com/post/principles-of-calm-technology/|undated|B|
|51|Microsoft HAX|Easy dismissal, easy correction, global controls, tell users about changes|https://www.microsoft.com/en-us/haxtoolkit/guideline/support-efficient-correction/|study 2019|B|
|52|BCG/HBR survey (1,488 US workers)|Heavy agent oversight is linked to "AI brain fry" (14% of AI users); self-reported|https://the-decoder.com/study-warns-of-ai-brain-fry-as-workers-hit-cognitive-limits-overseeing-ai-agents/|2026-03|C|

## User complaints

### Top 10 by frequency (only quantified ranking found)
Source: https://openchamber.dev/blog/ai-coding-complaints/ (2026-09-21; 30,782 complaint posts on Reddit, 1 Aug to 20 Sep 2026). Level C. The author sells a competing tool, labels were made by a language model (85% agreement on 120 samples), Reddit over-represents individual developers. It covers coding agents generally, not main screens.

1. Bugs, errors or crashes: 11.4%
2. High subscription or pricing cost: 11.1%
3. Excessive token consumption: 10.8%
4. Limited capabilities or scope: 10.2%
5. Slow response or latency: 10.1%
6. Unpredictable or inconsistent behaviour: 10.1%
7. Incorrect or buggy code: 9.9%
8. Workflow disruption or friction: 9.2%
9. Irrelevant or verbose output: 9.1%
10. Ignores or misinterprets instructions: 8.8%

### Screen-specific complaints (qualitative, not ranked)
| Complaint | Evidence | Link | Date | Level |
|---|---|---|---|---|
|Too many panels, no room, truncated paths, one git repo visible at a time|Cursor Agents Window thread (some users also liked it)|https://forum.cursor.com/t/cursor-3-agents-window/156509?page=2|2026-04-03/04|A (forum)|
|Redesign hides which project a chat belongs to, old chats hard to find, no bulk archive/read|Cursor forum; staff pointed to grouping options and the poster said that helped|https://forum.cursor.com/t/the-new-cloud-agents-view-is-really-bad/177554|2026-11-06 to 11-10|A (forum)|
|Lost work: desktop cleanup deleted worktrees with uncommitted files|Claude Code issue, closed 2026-09-24, recurrence reported 09-27, later locked|https://github.com/anthropics/claude-code/issues/96162|2026-09-22|A (user report)|
|Lost history: transcripts gone after an update|Issue report|https://github.com/anthropics/claude-code/issues/48334|not confirmed|C|
|Sessions vanish from sidebar though files remain|Issue reports|https://github.com/anthropics/claude-code/issues/60341|not confirmed|C|
|Cost surprises and limits drained fast|Trade blog round-up (Claude Code, Codex, Cursor, Copilot)|https://codex.danielvaughan.com/2026/04/10/billing-transparency-token-drain-trust-gap/|2026-04-10|C|
|Permission prompt fatigue|Small-project issues, e.g. 20+ approvals in one review run|https://github.com/adamTrz/agentflows/issues/478|2026-12-16|C|
|"Done" that is not done|Prolific: readers guessed 72% solved, real rate 31%, from the agent's final report|https://labs.prolific.com/posts/honest-finish-reports|not confirmed|C|
|"Almost right" answers|Stack Overflow 2025 survey (66%), seen via search only|no primary page opened|2025|C|

## Status warnings, conflicts, gaps
- Jules: search summary of https://jules.google/docs/changelog/ says turndown notice 2026-10-29, ends 2026-12-31. Do not treat as a current reference (B).
- Conductor: a third-party page says a shutdown was announced and reversed in Nov 2026 (C). https://swarmpane.com/blog/conductor-shutting-down/
- Cursor: a tracker claims the desktop app became "Grok Build" on 2026-11-30. Not verified (?).
- Cowork Dispatch (phone to desktop): no official page opened; sources disagree on whether progress is shown (?).
- GitHub Agent HQ: no dated 2026 entry for the agents panel found; description is from Oct 2025.
- visualstudiomagazine.com Copilot cost article returned HTTP 403; not used.
- Zed, Raycast, Factory, Notion, Slack, Superhuman: thinner evidence than Claude Code, Devin, Linear.
- No controlled study found that measures supervising parallel coding agents.
- Long changelogs (Codex, Devin, Warp, Claude desktop docs) were only partly read.
- Video release texts were not reviewed.
- Product pages can change; entries reflect 2026-12-23.

## Suggested first 12 to borrow (my judgement, not a source claim)
Patterns 1, 2, 3, 15, 10+11, 5+7, 35, 36, 19+24, 30+31, 33, 40+41.
