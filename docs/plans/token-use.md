# Why token use exploded, and how it comes down (T-1165)

2026-12-23. Measured from `data.db` (requests, compactions) and a replay of the manager's 1,156 calls of the day. Dollars are list prices, used as a measure; a subscription's quota is not billed this way. The "would have cost" numbers are a simulation, good to about a quarter.

| Day | Manager | Helpers | Together |
|---|---|---|---|
| 12-19 | 104 | 208 | 311 |
| 12-21 | 167 | 284 | 451 |
| 12-22 | 201 | 348 | 550 |
| 12-23 | 424 | 813 | 1,237 |

## Causes, largest first

1. **Helpers on the most expensive model, on jobs that were too big: 597 of the day.** 65 coder runs on Opus, average 9.5 each; 45 on Sonnet, average 1.9 to 2.3. The jobs differ in size, so this is not the pure price of the model. Opus runs grew to 400,000-690,000 tokens, and every call reads all of it again. 61 of 150 helper runs passed 300,000 tokens and cost 592 of 812. The prompt says "use the cheapest model that can do it"; the manager did not follow it.
2. **The window grew from 400k to 1M on 12-22 at 01:36 UTC, with the switch to Opus 5.6.** Nobody chose that. The manager's average context went from 202k to 501k tokens per call. With 400k the same day would have cost the manager about 187 in place of 424, with 200k about 129.
3. **Every pause over five minutes writes the whole chat again: 139 of the manager's 424.** 51 times. All cache writes use the five-minute cache, although Claude Code gives a subscription one hour within its plan. Why ours does not get it is unknown (usage credits, or how the host signs in).
4. **The finished task list was sent again 121 times: 87 of the 424.** About 12,300 tokens each, 421 of 429 entries long done.
5. **Work done twice.** Hiding things on the Workspace page and bringing them back: about 90 in the ten runs with those words in their title, on top of the reviews.

Causes 2 to 4 overlap, so they don't add up: together the manager would have cost about 112 in place of 424.

## What changes

| | Change | State |
|---|---|---|
| a | The manager's finished tasks are out of its list (421 files moved to a backup) | done by hand 12-23 |
| b | The host does that for every manager, in every project | to build |
| c | Chats and helpers condense near 200k tokens; the owner's own setting wins | to build, one number |
| d | The one-hour cache for the manager's chat (`CLAUDE_CODE_PROMPT_CACHE_TTL=1h`), five minutes for helpers | to build |
| e | A coder runs on Sonnet; Opus needs a line `Why opus:` in the brief, checked by the hook | to build |
| f | Smaller jobs: one outcome, stop and hand over at about 150k tokens | rule now, check in the hook later |
| g | The manager reads the risky parts of a change, not every line, and asks for shorter output | rule now |
| h | One figure on the Overview: cost per finished request, and what made it jump | later |

## Never again, in any project

The owner, 2026-12-23: make sure it does not happen again, it could be fatal in other projects. A rule in a prompt did not hold, so the app holds it:

1. **Every way a chat starts has the limits.** Host chats, terminal managers, jobs, Central, the CLI's own start: window 200k and the cache lifetime come from one function, and a test lists every place that starts Claude and fails when one goes around it. A new model with a bigger window changes nothing.
2. **The expensive model needs a reason.** The hook that checks a brief refuses `model: opus` for a coder, tester, writer or debugger without a line `Why opus: <reason>` (at least 15 characters) and says what to do: leave the model out. Architect and reviewer stay free. It works in every project, for every manager.
3. **A helper stops growing.** Past 150k tokens of context it is told once: commit what is done, report the rest as open. Past 250k its next tool call other than commit, test and report is refused with the same text. The manager sees it as a normal, partial report.
4. **The app notices by itself.** Every ten minutes the host compares each project's last hour with its own usual hour (median of the last seven days, at least 20 busy hours) and looks for the four known causes: average context, cache rewritten after pauses, one kind of attachment sent again, share of the expensive model. At three times the usual, or a context average over 250k, it acts: routing for new helpers goes to the saver setting for that project for the rest of the day, and the manager gets one line with the cause and the numbers. The owner reads one calm line in the Overview with the saving, and Undo. Nothing is stopped, and he is asked nothing.
5. **It stays proven.** A test replays a made-up day (pauses, 400 finished tasks, a model with a 1M window, a helper of 80 calls) through the real settings and fails when the cost passes a fixed ceiling.

Order: 1, 2 and 3 first (they stop the known causes), then 4, then 5.

Expected: the manager's part down by about 70 percent, coders by more than half. Measure on the first full day after the install, per finished request, not per day.

## Result: 2026-12-24, the first full day after the install

Same source (`data.db`, local days, this chat with its helpers, list prices). "Request" = an owner request closed that day.

| Day | Manager | Helpers | Together | Requests closed | Per request |
|---|---|---|---|---|---|
| 12-19 to 12-22 | 513 | 901 | 1,414 | 109 | 13.0 |
| 12-23 | 461 | 841 | 1,302 | 19 | 68.5 |
| 12-24 | 122 | 110 | 232 | 25 | 9.3 |

- Average context per call: manager 529k to 128k, helpers 215k to 83k. The largest helper call was 166k (687k the day before).
- Large cache writes of the manager (over 50k tokens): 49 to 5. Its writes now use the one-hour cache (5.3M tokens, against 1.1M with five minutes).
- Opus was 82 percent of the helpers' cost, now 9 percent. The manager still runs on it alone, and is now the larger half.

One day only, and requests differ in size: against the calm days before 12-22 the gain is about a quarter to a third per request, not the 80 percent that the comparison with 12-23 shows.
