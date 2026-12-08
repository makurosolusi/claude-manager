# Spec: live team activity in a Workspace chat

Owner, 2026-12-06, with screenshots of the nguirim chat:
> "The chat shows that something is working, but when I look there is no clarity: who is working, which workers, how far along, what is being done live. This confuses the user even though work is happening. In the end nothing is interactive or informative; it feels passive."

## What the screenshots show
- The sidebar shows a spinner on the project and the chat ("working").
- In the transcript, worker calls render as bare "Used 1 tool" lines, and the text says "coder is working on the landing page redesign".
- The team popover (Default · Max + 9 bots) lists **every bot as Idle**, including coder.
- The owner's terminal at the same moment shows a live worker: `tester  wkr-tester-landing-qa-01  19s · ↓ 30.5k tokens`.
- The composer shows "Paused to free up room. Send a message and Claude picks up…", although workers are still running.

## Target
1. **Fix the truth first (root cause).** Find out why the popover shows Idle while this chat's subagents run. Likely suspects:
   - a presence key mismatch (bot name vs agent type, or the project/session key);
   - subagent hook events not attributed to the chat's session.

   Fix it at the source, so every view using live presence (popover, face stacks, Agents page) is right. Also find out whether "Paused to free up room" can happen while the chat's workers still run. If it can, don't pause a chat with running workers. If pausing has to stay, the banner must say the workers keep running.
2. **Worker cards in the transcript.** An Agent/Task tool call renders as a card, not "Used 1 tool". The card shows:
   - the bot face and name (coder) and the worker name/description (wkr-tester-landing-qa-01);
   - the task in one line;
   - a live state (working with a spinner, done ✓, failed);
   - elapsed time and tokens if known;
   - the latest step ("Running bun test…", the latest tool) while running.

   Click to expand recent steps and the final report summary. Finished cards collapse to one line with the duration.
3. **Live team strip** above the composer while anything runs. For example: "2 working · coder (landing redesign, 3m) · tester (QA, 19s)", with faces. Click a worker to scroll to its card. It hides when nothing runs.
4. **Team popover:** working bots go first with "Working · <task> · 3m". Idle bots go below.
5. **Sidebar chat row:** the spinner's tooltip and aria-label name who is working ("coder, tester working").
6. **Data:**
   - Use what already reaches the page (hook events subagent-start/stop, transcript tool_use/tool_result, websocket, live bots API). No polling per worker.
   - If the description or token data isn't captured yet, capture it in the hook or transcript parser. Keep the hook budget (p95 ≤150 ms).

## Constraints
- No new dependency. Components ≤300 lines. English UI.
- Reduced motion; ARIA live region (polite) for state changes; keyboard reachable.
- Never read location/localStorage during render.
- Privacy mode masks paths in task text.

## Acceptance
- Tests: the presence attribution (a subagent running in a chat → the bot shows Working in that chat's team), the worker card states, the strip visibility, and the pause rule.
- Screenshots (dark, 1440 and 390): a chat with 2 running workers, and a finished one.
- Full suite green, review, install locally. No release.
