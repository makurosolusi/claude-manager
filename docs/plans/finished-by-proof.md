# Finished work closes on proof, not on the owner's click (T-1892)

The owner: "this is work you, an agent or the system can validate; once you are sure the release succeeded it should not need my
verification, and the same for similar cases."

## What was wrong

1. Every owner request in `review` read "Done, just needs your check" with a "Done" button, though the manager, a reviewer and the
   checks had already proven it. 28 stood there at once.
2. A request the manager had closed with evidence was opened again when its helper sent a late follow-up (T-1883: done 12:07:31, a
   resume at 12:10:53 put it in progress, then in review for good).
3. Drive never counts `review`, so nobody reminded the manager to close one.
4. Drive tells the manager to park a task with TaskUpdate, which fails for a task of an earlier chat list ("Task not found").

## The rule

A finished request is the **manager's** to check and close. It is the owner's turn only when

- a step or question about it is open for him (a parked step, `owner_question` with its `task`): money, taste, what only he can try; or
- its manager is gone, so nobody else can close it.

He can still say "Done" or "Not right yet" at any time from the row's menu, the details and the closed list. A close keeps its Undo.

## Host

- `RequestRow.yourCheck?: true` (`tasks/requests.types.ts`, set in `board/requests.host.ts`): the request is in review, state
  `checking`, and its chat is gone (no `managerId`, or `chatOf` gives null). Absent in every other case. The live card and any other
  host read that says whose turn a checked request is follow the same function.
- `tasks.finish.ts` `asks()`: a request that looks done is offered to him after a day only when its manager is gone. With a manager
  it is offered only when nothing moved for 14 days, as every stale request.
- **A late follow-up does not undo a close** (`tasks.sync.ts`): when a resumed run took a `done` task back to `in_progress`, and that
  run then ends well (not failed, blocked or partial) and left no edits that are uncommitted or not in the main branch, the task goes
  back to `done` with the result, `doneAt` and `unverified` it had, and a history row saying so. Anything he said or moved in between,
  or real new edits, leave it in `review`.
- **Drive** (`host/drive.rules.ts`, `drive.wake.ts`): owner requests in `review` with no live run, no open step and nothing waiting on
  the owner count too. The wake names them apart: "Finished, not closed: T-… Check each yourself and close it with tasks_close
  (evidence and result). Only when something about it is his alone (money, taste, his own device): owner_question with its task."
  Same gaps, daily cap and no-progress stop as today.
- A task with an open owner question, on itself or its request, waits on the owner: Drive leaves it out. The wake text names
  `owner_question` with the task number as the way to park one TaskUpdate does not know.
- Manager prompt: one line with the rule, inside the prompt's size budget.

## Web

- `atManager` (`lib/requests.smart.ts`): `checking` and not `yourCheck`. Such a row stands under "Running", says the manager is
  checking it, has no main button; "Done" and "Not right yet" are in its menu.
- `lib/tasks.verdict.ts`, `tasks.signals.ts`: a request in review is no longer his by itself, only when it is in "Needs you" or
  `yourCheck`.
- Counters ("To check"), the project progress, the board card, live cards in the chat and the next-step line agree with the row.
- A closed row's time reads "took 56 min" / "butuh 56 mnt", not "in 56 min" / "dalam 56 mnt", which reads as the future.

## Not in it

Auto-closing without a manager's word stays as strict as it is (`completeGuard` plus the change seen in the main branch).
</content>
</invoke>
<invoke name="Bash">
<parameter name="command">cd /Users/bip/Projects/claude-manager && git add docs/plans/finished-by-proof.md && git commit -q -F - <<'EOF'
docs(plans): finished work closes on proof, not on the owner's click

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF