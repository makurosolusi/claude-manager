# Light work first (T-2711)

The owner, 1 January 2027: light requests wait behind the hard one, so every time he asks, much is still open although it
was easy, and the release is put off again and again while the hard one is being repaired.

## What the data says

Finished requests of the last twelve days, helper time against the time until they were done:

| Work | Done after | Request |
|---|---|---|
| 2 min | 0.8 h | numbers and times read aloud |
| 5 min | 12.2 h | look into built-in dictation |
| 9 min | 3.6 h | one place for the voice button |
| 12 min | 11.3 h | spoken answers within seconds |
| 129 min | 10.6 h | one voice button |

They were open next to one request of 49 hours of helper time (93 hours open).

## The cause

Nothing in the app knows how big a request is, so nothing can put a light one first:

1. The one order of the work (`judged` in `src/tasks/tasks.hanging.ts`) is: in progress first, then priority, then oldest.
   The hard request is always "in progress", so it is always first. `queuesOf` in `src/board/requests.host.ts` sorts the same way again.
2. Drive tells an idle manager to "continue with the first": the hard one.
3. The manager's instructions say nothing about order, and nothing about a release that need not wait for the hard one.
4. `est_min` exists on every task, but only helpers' tasks get it.

## The rule

**Size.** A request has a planned length: the manager's own estimate in minutes for the whole work with its checks, given when
it files the request (`minutes`, kept in `est_min`). The time really worked (`workedMs` over the runs of the request and its
steps, a run that goes on counts until now) corrects the guess: size = the larger of the two.

| Size | Minutes |
|---|---|
| light | up to 30 |
| medium | 31 to 120, and a request nobody estimated that has worked less than that |
| hard | more than 120 |

So a "light" request that keeps failing turns medium, then hard, by itself, and makes room for the others.

**Order.** One comparison, exported and used by every list: what is only material last; urgent (priority 0) first; then light,
medium, hard; then in progress, priority, oldest, number. A step has the size and the urgency of its request.

**Start.** When a manager starts a coder for a hard request while a light one of the same chat is its turn (nobody works on it, it
does not wait for the owner, nor do all its open steps, and it is not put off), the start is held, in the place and the manner of
the rethink hold (`rethink.check`). The text names the light ones with their minutes and the ways on: start or finish them now, the
hard one can run beside them; put one off with `request_decide` and a reason, which the owner sees; or ask him with
`owner_question` when only he can move it on. Never held: an urgent request, a light or medium one, any
other role, a message to a helper, and whenever something cannot be read.

**Filing.** The answer of `request_file` says the size and the place: a light one names the hard one it goes before; a hard one
says how many light ones go first.

**Closing.** When a request is closed as done and what is left as the manager's turn or in work is only hard, the answer of
`tasks_close` says so, with the time worked: tell him in one line what is ready and what is left, so he can choose a release without it.

**Instructions.** The manager's prompt says the rule in a few lines: give the minutes, light first, hard ones run beside them on
their own branch so they never hold a release, and an answer to "what is still open" lists the light ones first.

## Not done

- No new setting, no new page, no question to the owner. His lists follow because they read the same order.
- No forced split or stop of a hard request: the rethink hold does that when it is stuck.
- The planned minutes of a request do not make a "took longer than planned" item in his attention list: that is the manager's to solve.
