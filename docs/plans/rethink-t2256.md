# A manager that stops patching and thinks again (T-2256)

The owner's words: "lalu pada manager tambahkan kemampuan untuk tidak terus menerus menambal atau infinity menambal , sesekali jika mentoh harus cari solusinya dari internet dengan data sebaru dan teknologi terbaru , lalu berusaha menemukan cara dari sisi yang berbeda yang mungkin tidak terfikirkan , lalu bisa mengembangkan ide dan cara dari maslah yang dihadapi sambil mengaji ulang kesulitan dang dihadapi ditambah data baru yang didapat dari internet dan ivaluasi pengembangan , bisa menalar percobaan dan kemungkinan berhasil walau belum pernah ada manusia dan project yang mengembangkannya , mampu dan bisa menjadi visioner untuk menemukan solusi dan memecahkan masalah dengan efesien , praktis dan cerdas"

Six wishes: (1) no endless patching; (2) when stuck, search the internet for the newest data and technology; (3) ways from another side; (4) develop ideas while looking at the difficulty again, with the new data and an evaluation; (5) reason about experiments and their chance, also where nobody built it before; (6) visionary, yet efficient, practical and smart.

Research: [patch-loops-t2256.md](../research/patch-loops-t2256.md).

## What is wrong today

The manager's prompt already says "Two failed rounds on the same root cause: stop patching". It did not help, for two reasons:

1. **The rounds do not fail.** Each fix reports "done" and its tests pass; the owner finds the next hole. A rule that counts failures never fires: among 615 coder and debugger launches since 25 Dec, not one had two failed rounds on the same matter.
2. **A sentence does not change behaviour.** The research says the same (warnings and nudges: no measurable change). Something has to stop the next patch.

## The rule: when a request is stuck

Counted by the app from its own data, on the **root request** (the top of the parent chain) of the launch.

| Signal | Stuck when |
|---|---|
| **owner** | he said twice or more that it is still wrong, each time after work on it had ended; once is enough when three or more coder or debugger rounds on it had ended within 72 h before. His words decide: a phrase that says something does not work, is unchanged or became complicated ("masih error", "belum bisa", "still not", "membuat rumit"); "belum", "error" or "why" alone may be a new wish. The manager's `stillWrong: true` (`request_file`) adds what the words do not show; its `false` takes nothing away. "Not right yet" always counts, and naming the patching ("kamu mulai menambal lagi") is enough by itself. When the merge makes the request stuck, the answer of `request_file` says so |
| **failed** | two or more rounds on the same matter ended FAILED, were judged FAIL by a review, or were reverted, within 72 h, on any model |
| **repaired** | this brief is a repair, and the same source file was already repaired three times or more on this request within 72 h |

Replayed with the finished rule on what really happened (25 to 29 Dec, 619 launches, `scripts/rethink.replay.ts`): it would have asked **3 times, 0.5 %**: twice for the web page in a window behind (28 Dec 17:36, five hours before that way was given up by hand, and 22:51) and once for mouse and keyboard (29 Dec 10:00). Independent reviews took three false reasons away before the release: repairs of a file on *other* requests, new wishes that only sound like a complaint, and a round that had paused as BLOCKED and then ended DONE.

Its first real hold (29 Dec 21:15, mouse and keyboard, the Open and Save window) led to two projects that had met the same fault that month and to a file that must be refused although Open is enabled.

A note (below) opens the way again. After it, only what is newer than the note counts: another "still wrong" after more work ended, two more failures, or three more repairs of the file.

**What is held:** a manager's launch of a `coder` on a stuck request, and a message that wakes an *ended* coder of it. **Never held:** researcher, internet-data-researcher, architect, debugger, reviewer, tester, critic, writer, any worker that is still running, a launch whose request cannot be found, and everything when the host does not answer (fail open).

## The note: thinking again, in writing

`claude-manager rethink new --task T-n` prints a note with everything the app already knows filled in. The manager fills in the rest and saves it with `claude-manager rethink save --task T-n --file - <<'EOF'`.

```
# Rethink T-2140: <title>
## What he still sees
> 28 Dec 14:35 "<his words>"            (filled in, every message of his on the request, newest last)
## What was tried
- 28 Dec 15:10 coder (opus): <goal> -> ended done; he said it was still wrong 40 min later   (filled in)
## Why those tries did not cure it
## Root cause now
## New from the internet
- 2026-11-12 https://...: <what it teaches us>
## Ways
1. <name> | chance: 60 % | cost: 1 h | cheapest proof: <what would show it fails or works>
2. <name> | ...
3. <name> | unusual | ...
## First trial
Way: 1
Works when: <a check that fails now and passes after>
Stop when: <time, tries or result that ends it>
```

Above "Ways" the template gives four questions, one line each: *Where does this start, and can it be solved there? Can the thing that breaks be left out altogether? Who solved the same problem in another field or product? What exists since this year that did not exist when we chose this way?* And one line with the record so far: "Your estimates so far: said 65 % on average, 3 of 8 worked." (left out below 3 results).

Checked on saving; every problem is named in one answer, not one at a time:
- each section has text of its own (more than 40 characters; the filled-in ones may stay as they are);
- "New from the internet": three links or more from two or more sites, each `https` with a date; at least one from the last 12 months. Each link is opened once (5 s, at the same time): one that does not exist (404, 410, unknown site) is refused, one that merely refuses robots is fine, and without a network the check is skipped and the note says so;
- three ways or more, each with a chance (0 to 100), a cost and a cheapest proof; one or more marked `unusual`;
- the first trial names a way of the list, "Works when" and "Stop when".

`claude-manager rethink result --task T-n --way 1 --outcome worked|failed --learned "<one sentence>"` closes a trial. After "failed", the next way may be tried without a new note: `rethink try --task T-n --way 2`. When two ways have failed, or none is left, a new note is needed, and the template asks for a different frame: "Two ways failed. Which belief do they share?" Until one of the two is done, a coder on that request does not start (found by the trial on a running host, 29 Dec: at first only the command `try` refused, and the patching could go on without any way).

`claude-manager rethink skip --task T-n --why "<sentence>"` says "this is not a loop" (a new wish on an old request, for instance). It counts once until the next note, and the owner sees it on the request.

`claude-manager rethink list [--task T-n]` shows the notes, their ways and the record of estimates against results.

## What the helper gets

A fresh helper with an honest list of what failed does better than one that carries on in an old chat, and better than a fresh one that knows nothing (research). So the launch after a note is a new worker, and the app itself adds to its start text (up to 900 characters): the way on trial, "Works when", "Stop when", and "Tried before, did not cure it:" with one line per try. The manager does not have to copy it.

## What the owner sees

- The manager tells him in one line that it stopped patching and what it tries now (prompt).
- On the request's window a part **"Thought again"** ("Dipikir ulang"): the date, the root cause in the manager's words, the ways as a short list with chance and outcome (being tried, worked, did not work, not tried), the links behind "Sources", and a skip with its reason. Nothing to press.

## Built from

| File | What |
|---|---|
| `src/rethink/rethink.types.ts` | `Stuck`, `Way`, `Note`, `RethinkView` |
| `src/rethink/rethink.rule.ts` | pure: `stuckOn(facts, launch, now): Stuck \| null`; the words of "still wrong" and of a repair (Indonesian and English) |
| `src/rethink/rethink.facts.ts` | reads the facts from tasks.db and `verify/track.jsonl` |
| `src/rethink/rethink.note.ts` | pure: `template(...)`, `parseNote(text, now): { note } \| { problems }` |
| `src/rethink/rethink.links.ts` | `deadLinks(urls, fetch)` |
| `src/rethink/rethink.store.ts` | tables `rethink_notes`, `rethink_ways`, made on every open like `task_holds` (no version bump) |
| `src/rethink/rethink.host.ts` | host verbs `rethink.check`, `rethink.new`, `rethink.save`, `rethink.try`, `rethink.result`, `rethink.skip`, `rethink.list` |
| `src/commands/rethink.command.ts` | the commands |
| `src/commands/hook.rethink.ts` | PreToolUse on Agent, Task and SendMessage of a manager: asks the host (1.5 s), holds or lets through, and passes the text for the helper to `stashBrief` |

Decided:
- **The host decides, not the hook.** It has the database open, and one place holds the rule. The hook loads nothing for other tools.
- The rethink check runs **before** the escalation check (`verify.escalate`): a stuck request gets this answer, not "use opus".
- The request of a launch is found with `explicitRef` and `finder` (tasks.link.ts) with the manager's mirror scope, then up the parents. For a message to a worker: its last run's task.
- Files that never count for "repaired": tests, docs, `changes/`, and generic names (index, main, types, utils, config, readme, package, changelog).
- "Failed" counts only `status`, `review` and `revert` lines of the track file, never `claims` (an inaccurate report is not a failed fix).
- Text of the hold, at most 900 characters: why (his words with dates, or the file and its repairs), what still works without a note, and the two commands.
- Every note, trial, result and skip is a line in the task's history (`kind: field`, `field: rethink`).
- Notes hold his words and links, so they stay in tasks.db (0600) and never go to feedback or a log.

## Pieces

1. **The rule and the note** (coder, opus): `src/rethink/**` but the host file, with tests, and the replay as a script `scripts/rethink.replay.ts`.
2. **The hold and the commands** (coder, opus), after 1: host file, command, hook, stash, guide topic.
3. **"Thought again" on the request** (coder, sonnet), after 1.
4. **The manager's prompt** (me): the sentence about two failed rounds becomes a short section.
5. Tester: a stuck request in an app folder of its own, from the hold to the result; critic on the request's window.

## Done when

- The replay on this Mac's data asks on at most 5 % of the launches and catches the five requests on which he said twice that it was still wrong (T-696, T-877, T-1169, T-2081, T-2140).
- With a stuck request: the next coder launch is refused with the reason and the command; a researcher passes; a note with a dead link or two ways is refused with every problem named; after a good note a fresh coder starts and its start text holds the failed tries.
- Host down, unknown task, unreadable database: nothing is held.
- An ordinary launch costs less than 30 ms more.

## Later, only by numbers

Undo ping-pong (a fix that removes an earlier fix's lines); a hold on closing a stuck request without a check that failed before; choosing the model from the counted results.
