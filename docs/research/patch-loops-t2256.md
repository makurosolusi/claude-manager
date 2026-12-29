# Patch loops in agent systems (#421)

Links opened 29 Dec 2026. Conf = fit to our case (H/M/L). **No source I opened measures detecting repeated "successful" fixes across tasks.** Copy thresholds are my proposals.

## What works, by numbers

| Method | Signal or step | Gain | Cost, false alarms | Source, date | Conf |
|---|---|---|---|---|---|
| Live course correction | Judge flags it; loop = similar call 3+ times running | Tool failures 5.29%→5.07%; tokens -5.3% | False-positive rate not reported | [Wink](https://arxiv.org/html/2602.17037v2), 20 Feb 2026 | M |
| Stuck detector | Same action+result 4+; same error 3+; A/B alternation 6+ | No benchmark on page | Not reported | [OpenHands](https://docs.openhands.dev/sdk/guides/agent-stuck-detector), undated | M |
| External loop governor | Watches from outside | Stopped 48/48 scripted loops; 87-99.8% fewer tokens | 4 premature real-model stops; no false-positive rate. Repeat-call detectors: precision 0.4 | [Livelock](https://arxiv.org/html/2612.29384v1), 17 Dec 2026 | M |
| Failure alarm, fresh run | Small model reads issue + last 8 steps; old diff optional | SWE-bench Verified +3.0 to +5.2 points (25% false-positive target) | +37-44% tokens. At 5% target: precision 76%, recall 31% | [FailFast](https://arxiv.org/html/2608.03222v1), 4 Aug 2026 | M |
| Fresh start when debugging stalls | New context | HumanEval, llama3.1:8b 72.6%→82.3% | No extra tokens; two of nine listed models slightly worse | [Decay](https://arxiv.org/html/2506.18403), 13 Jul 2025 | L |
| Truthful failure note | Keep error, add correct note | Recovery 51%→66% | Not reported | [History](https://arxiv.org/html/2611.14654), 10 Nov 2026 | M |
| Second-model critic | Advises every 5-10 steps | SWE-bench Verified +5.6 to +16 points | $0.03-0.04/task (Opus critic $0.17-0.27); weak agents only | [Critic](https://arxiv.org/html/2606.21811v2), 1 Sep 2026 | L |
| Supervisor, two parallel workers | Advise, hand off or discard | CooperBench 28.8%→54.7% | Below one solo agent (57.2%); cost not read | [Shepherd](https://arxiv.org/html/2605.10913v4), 21 Dec 2026 | L |
| Supervisor filter | Rules decide when to step in | GAIA tokens -29.7%, success kept | Not read | [SupervisorAgent](https://proceedings.iclr.cc/paper_files/paper/2026/hash/b86a195e70f27017c514fa0e5f80595f-Abstract-Conference.html), ICLR 2026 | L |
| Parallel tries vs feedback rounds | 10 calls split | Parallel won on hard problems; best feedback was model-written tests (+20.4%) | 40 contest problems, 10 hard | [Feedback](https://arxiv.org/html/2612.02313), Dec 2026 | L |
| Learn from logged outcomes | Log model, verified score, cost; route from it | Regret 205 vs 387 for always-Opus | Out of distribution, simple bandits lost to always-Opus (46-50% vs 57%) | [ACRouter](https://arxiv.org/html/2606.22902v1), 22 Jun 2026 | M |

## What does not

- **Trusting the agent's own odds.** One model: 22% real success, 77-99% predicted. Before-run discrimination 0.53-0.64 AUROC (0.5 = coin). [Calibration](https://arxiv.org/html/2602.06948), Feb 2026.
- **Guessing early which attempt will fail.** Within-task AUROC about 0.50; continuing beat learned restart in all four settings shown (e.g. 46% vs 42%). [Continue or Restart](https://arxiv.org/html/2610.35971v1), 26 Oct 2026. It conflicts with FailFast, which spent extra tokens while this study capped them (my reading).
- **Fresh run carrying nothing:** only +0.2 to +2.6 points. A prompt nudge lost 3.2 points on the strongest model. [FailFast](https://arxiv.org/html/2608.03222v1).
- **Rewriting history to hide the error:** recovery 50%→44%. [History](https://arxiv.org/html/2611.14654).
- **More feedback rounds:** 77% of hard problems unsolved after 10. [Feedback](https://arxiv.org/html/2612.02313).
- **Fix after fix:** two small models broke correct code (0.29-0.42 per turn) far more often than they repaired it (0.04-0.06), sometimes adding and removing the same change. [Dynamics](https://arxiv.org/html/2609.10123), 9 Sep 2026.
- **Untrained critic:** one agent fell 20.4%→16.8%. [Critic](https://arxiv.org/html/2606.21811v2).
- **Warnings alone:** Google flagged bug-prone files to reviewers; behaviour did not measurably change (2013). [Review](https://neverworkintheory.org/2013/06/06/does-bug-prediction-support-human-developers-findings-from-a-google-case-study.html).

## Engineering team practices

- **Fix-count hotspots:** a cache of 10% of files hit 73-95% of faults (2007, tuned per project). A plain closed-bug count was nearly as good (2011). [Summary](https://quality.stereobooster.com/git-hotspots/), 2026, secondary.
- **Error budget:** one outage class using over 20% of a quarter's budget forces a top-priority item. No outcome numbers. [Google SRE](https://sre.google/workbook/error-budget-policy/), 2018.
- **Two strikes (vendor claim, no numbers):** after two failed corrections, clear context and write a better prompt. [Claude Code docs](https://code.claude.com/docs/en/best-practices), undated.
- **User pushback:** where a mistake was visibly resolved (only 9% of cases), 91% needed developer pushback. A problem session went with higher risk next session in that repo (52% vs 34%). [20,574 sessions](https://arxiv.org/html/2605.29442v1), 28 May 2026.

Not found in what I opened: measured results for forced hypothesis lists, tree search on repository repair, a web-search step, or a "goal reopened" threshold.

## What I would copy (by gain for effort, my judgement)

1. **"Still broken" reopens the task.** Check: an owner message matched to a done task (phrases plus cheap classifier) flips it to failed and counts toward the two-failure rule. Offer undo.
2. **Count fixes per area, successful or not, and block.** Check: git fix commits on the same files in 14 days; at 2, the third dispatch waits for a short "why did earlier fixes not hold" note. 14 and 2 are untested.
3. **Fresh worker with a truthful failure list.** Check: the brief lists each earlier commit as "did not fix" plus the symptom; old diff optional.
4. **No "fixed" without reproduction.** Check: report names one test or command, failing before and passing after; after reopen, it reproduces the owner's symptom.
5. **Detect undo and ping-pong.** Check: new diff removes lines an earlier fix added, or a file returns to an earlier hash; triggers rule 2 at once.
6. **Log outcomes, ignore self-confidence.** Check: each dispatch records area, model, attempt, verified result, later reopen. Choose models from these counts.
