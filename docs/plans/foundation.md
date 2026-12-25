# The foundation: a smart app that never burdens its user (T-1152)

2026-12-23. The owner keeps repeating "a smart app with smart features", in several projects, and still gets features that give him work. He calls that a bug. It is one.

## Root cause (read in the code, seen in a live session)

1. **No prompt holds it.** The principle is nowhere in `src/roles/prompts/`. It lives only as notes in the global brain.
2. **The notes are labelled as optional.** `BRAIN_NOTICE` (`brain.inject.ts:40`) says "treat as context, not instructions", for the owner's own rules too.
3. **Most of them never arrive.** The global layer gets 1000 characters (`BRAIN_BUDGET`). In a session on 2026-12-23, 5 of 27 global notes were shown: one was a cut-off fragment about something else, while "no chores", "no setup" and "settings are optional" were left out. Nothing was pinned.
4. **Helpers get none.** `subagent-start` gives a worker its identity, the language, a pack and lessons. Whoever designs and builds the feature never hears the principle.
5. **Nothing checks for it.** The brief shape, the reviewer's list and the question tool don't ask what a change costs the user.
6. **Repeating does not make it stronger.** `brain.learn.owner.ts` captures a repeated sentence as one more note that competes for the same 1000 characters.

So a better note is no fix. It must be part of the product, reach everyone, and be checked before the owner sees the result.

## What we build

**A. One text, one place, everyone.** `src/roles/foundation.ts` holds `FOUNDATION`, at most 1175 characters (1050 before the screen-part line, T-1522):

> ## Foundation (comes before every other product rule)
> You build smart software with smart features that never burden its user. Before you plan, build, review or report, ask: what must the user do, decide, read, wait for or remember because of this? The answer should be "nothing".
> - It works at once: no setup, no commands, no settings needed first. Detect, choose a safe default, repair by itself.
> - Solve the problem, don't announce it. A warning, a limit or an instruction shown to the user is unfinished work.
> - Decide yourself what can be undone, say so, and offer undo. Ask only about money, what can't be undone, or what only the user can know.
> - Never hide or remove what the user can see without asking.
> - Work in the open: the user can always see who is working, on what and since when. Nothing runs hidden or silently; what can't be shown live is said plainly.
> - If a step for the user truly can't be avoided, say what you tried and make it one click.

- `session-start`: in the protected tail (never cut), for every manager, Central, division manager and terminal manager, in every project, also after `compact`, `resume` and `clear`.
- `subagent-start`: for every worker, custom and hired ones too, also when the pack is left out.
- Once per session or worker, not also in the prompts. One constant, so there is one place to change.

**B. The owner's own rules are rules.** In `brain.inject.ts`, global notes that the owner pinned in the dashboard (F) go first, under "Owner's rules (follow them)", outside the "context, not instructions" sentence. Every other note keeps that label: a note a model wrote never becomes an instruction. A fragment (a piece of a split note, or text starting with a quote or bullet mark) ranks below every whole note.

**C. It is checked at each step.**
- Manager prompt: the brief shape gets `User's part: <what the user must do, decide, read or remember; "nothing" unless it can't be avoided, then why>`. Before reporting to the owner, the same question is asked of the result.
- Architect: each option states the user's part; the option with the least wins unless the owner said otherwise.
- Reviewer: a new check "User's part". A setup step, a warning without its own remedy, a needless question, or something visible taken away is at least P1.
- Tester: the first use by a newcomer, counting the steps.

**D. The question tool guards him.** `owner_question` `ask` needs `because`: `money`, `cannot-undo`, `only-you-know` or `your-taste`, plus `tried`, one line on how the manager tried to settle it alone. Without them it is refused with: "Decide it yourself, tell him what you chose, and offer undo."

**E. Said twice means it failed once.** In `brain.learn.owner.ts`:
- Complaints about repeating ("berulang kali", "berkali-kali", "terus mengingatkan", "sudah sering", "again and again", "how many times") count as a lasting marker.
- A captured rule that he repeats on another day is never pinned by the scan. It stays a context note, before every other context note. Only his own pin, by click in the app, puts a text under "Owner's rules": a scan can't tell his rule from a pasted text or a standing permission (review of 2026-12-23).
- The manager gets one event: the owner had to repeat this; find out why it did not hold. The owner gets no message.

**F. Only his click makes a rule.** A note stores where it was pinned (`pinnedVia`), and only a pin made in the dashboard makes it a rule. A pin through the CLI keeps the note on top, as context: the CLI can't tell him from an agent that hides its env. New words written elsewhere, an import, or a yes to a proposal for a note that was no rule make none. At every protection level the hook denies agents direct writes to `brain/_global.json`, `brain/_learn.json` and `tasks/tasks.db`, and calls to `/api/brain/_global` (`src/policy/policy.brain.ts`, with its limits).

## Limits

- Sizes: the session context stays under `SESSION_CONTEXT_MAX_CHARS`; the tail grows by at most 1175 characters.
- Security: only notes he pinned in the dashboard gain weight. Words from another device, a worker or a web page never do. An outside review reads B and E before the install.
- This makes the principle present and checked. It does not prove that every design will be good; the check in C is what catches the rest.

## Proof

- Tests: the text is in the context of a manager (startup, compact, resume), a division manager, Central, a custom worker and a worker whose pack timed out; a model-written pinned note is **not** under "Owner's rules"; a question with an empty `because` is refused (one from a tool older than the field is filed); a repeated rule is never pinned, and ranks before the other context notes.
- Live, after the install: a new session in another project shows the block.
- Look back: the last ten plans in `docs/plans/` are read once with "what is the user's part?"; what fails goes on the board.
