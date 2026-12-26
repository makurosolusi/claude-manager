# Prompts and briefs that fit the model (T-1901)

Owner's words: "2 hal yang harus kamu benahi prompt dasar pembentuk yang mereka miliki saat ini dan prompt atau tugas yang kamu berikan ketika berkeja harus detail, dan kedepannya untuk project project lainnya jadi ini bug yang harus diperbaiki".

## The fault
The manager runs on opus and writes briefs that opus would understand. The helpers run on sonnet and haiku. They take words literally, do not fill gaps, and see nothing of the manager's chat.

Measured in one long manager chat: 92 of 216 sonnet coder jobs (43%) needed a follow-up; briefs over 800 words 82%, under 300 words 30%; opus coders 4 of 15. The follow-ups had few causes:
1. reported done without looking at the result (screens above all);
2. fixed one place, left the same fault in others;
3. stopped because a test or a word list was not in "Own";
4. missed odd inputs (empty, invalid, too long);
5. started from the wrong branch;
6. the brief itself left a choice open or bundled several results.

What Anthropic's docs say (read 2026-12-27): sonnet "interprets prompts literally and explicitly", so state the scope (prompting-claude-sonnet-5); numbered steps when order or completeness matters, and examples in `<example>` tags (claude-prompting-best-practices); a subagent "doesn't see your conversation history" (code.claude.com/docs/en/sub-agents); have coding agents run a real check before they report, and keep going until everything asked is done (prompting-claude-haiku-5-5, prompting-claude-sonnet-5-5). Not found there: a checklist rule for small models, or a best length for a system prompt. Those parts rest on our own numbers.

## What changes
- **Part 1, base prompts.** Every agent file claude-manager renders gets a "Check yourself" section that fits the agent's model. Change the agent's model and the section follows.
- **Part 2, the manager's prompt.** How to write a brief for the model that reads it.
- **Part 3, a check at launch.** A manager's brief for a haiku or sonnet helper that lacks the basics is refused with the missing lines named. A prompt can be forgotten in a long chat; this can't.

All three ship in the app, so they hold in every project with no setup.

User's part: nothing.

---

## Part 1: the section per model

New file `src/roles/roles.care.ts`:
- `careOf(model: string): "steps" | "checks" | "none"`: haiku → `steps`; opus and fable → `none`; everything else (sonnet, full ids, `inherit`, unknown) → `checks`. Match the family inside full ids too (`claude-haiku-5-5` → `steps`).
- `careBlock(role: Role): string`: `""` for `none`, else the text below, chosen by `careOf(roleModel(role))`, `canEdit(role)` and `canRun(role)`.

Where it goes in the rendered file:
- inside `workerRules(role)`: between the last working rule and `## Report`;
- a role without `{{WORKER_RULES}}` (custom or hired): at the end of its prompt;
- never for the manager and Central;
- never in a copy that leaves the machine or can be imported again (`agentfile.export.ts`, `market.publish.render.ts`, `backupRole` in `market.fire.ts`): the receiver's app adds its own. `renderRole` takes a third argument `{ care?: boolean }`, default true; these three pass `false`.

### Text for agents that edit files

```
## Check yourself
{STEPS_LINE}Before your first change, write down:
{START_LINE}- Results: every outcome the brief asks for, numbered, each with what you expect to see. Add the odd cases: empty, missing, invalid, very long, done twice.
- Same elsewhere: search for every other place with the same pattern, text or fault and list it with `path:line`. Change those in your files, report the rest.
{CHOICE_LINE}
Work until every result on the list is done; the hard one is not a reason to stop after the easy ones.
Before you report, go through the list again:
- Try each result, compare it with what you expected, and mark it done or not done. One not done makes the report PARTIAL.
- Tests, messages and translations that state the behaviour you changed are part of your change, unless the brief gives them to someone else: update them and name them.
- Something on screen changed: open real pictures, narrow and wide, in the theme the brief names, with long text and missing pictures. Not opened: write "not seen on screen".
<example>
Brief: "Show the year on a card's date only when it isn't this year."
Results: 1. this year → "27 Dec". 2. last year → "27 Dec 2025". 3. no date → nothing. 4. broken date → nothing, no error.
Same elsewhere: src/list.tsx:88 formats it alike → changed too. src/mail.ts:12 → not my file, reported.
</example>
```

- `{STEPS_LINE}`, only for `steps`: `Do the brief's steps in its order, one at a time, and check each before the next.` + newline
- `{START_LINE}`, only when the role can run commands: `` - Start: `git status` and `git log -1` show the branch or commit the brief names. If not, and the brief doesn't say how to get there, stop and report. `` + newline
- `{CHOICE_LINE}` for `checks`: `- Open choices: where the brief can be read in two ways. Small and easy to undo: take the simplest and name it in the report. Otherwise stop and report the options.`
- `{CHOICE_LINE}` for `steps`: `- Open choices: choose nothing yourself. A step that doesn't fit what you find, or leaves a choice, means stop and report it.`

### Text for agents that don't edit files

```
## Check yourself
- Before you read, write down each question or check of the brief, numbered.
- Answer under the same numbers and leave none out; "not found", with where you looked, is an answer.
- Open the source and read the exact line. A search hit, a file name or your memory is not evidence.
- One hit: search once more before you call it the only one.
- Before you report, count: as many answers as questions, each with its `path:line` or URL.
{ONLY_LINE}<example>
Questions: 1. Where is the timeout set? 2. Who can change it?
1. 60 s, src/http.ts:12. 2. Not found: searched "timeout" in src/config and docs.
</example>
```

- `{ONLY_LINE}`, only for `steps`: `- Answer only what is asked: no advice, no design.` + newline

### Role prompts that contradicted this
- `coder.prompt.ts`, "Stop and escalate", replace the line with: `- A design decision is open, or a file the brief gives to someone else needs changing: finish what doesn't depend on it, then stop and report the file or the options.`
- `debugger.prompt.ts`, Method 7, replace with: `7. Re-run the failing command and the tests of the files you touched.` (it said "relevant suite", against the targeted-tests rule)
- `researcher.prompt.ts`, Method 1, replace with: `1. Turn each question into what counts as an answer (a path, a value, a yes/no with reason).`

## Part 2: the manager's prompt

`manager.prompt.ts`, "How to work", steps 4 and 5 become:

```
4. Use the cheapest model that can do the job (Agent `model`): `haiku` only for mechanical work, `sonnet` for normal implementation, `opus` for hard reasoning: choices still open, parts that depend on each other, a job that failed twice. Owner-intent documents need at least `sonnet`.
5. Write each brief for the model that reads it, not for yourself. It sees only the brief: not this chat, his pictures or your reasons, and it takes words literally. `opus`: goal, limits and check are enough. `sonnet`: also every choice made, exact places, each case with its expected result. `haiku`: also numbered steps and one example of the finished answer. One result per brief: what can be checked on its own is its own brief. Never send a brief written for one model to a smaller one. Shape:
   Task: #<n> (your TaskCreate number) or T-<id> (a task the owner sent) — a filed request goes in as `task: T-n`
   Goal: <one outcome, and why it matters>
   Context: <what you already know or ruled out; the branch to start from; what to read first, with path and function>
   Own: <files or globs it may change, with their tests and words> · Don't touch: <others' files>
   Decided: <each choice you made, so none is left open>
   Cases: 1. <situation> → <expected result>; 2. … (also empty, missing, invalid, very long, twice)
   Wrong if: <a result that looks right but isn't>
   User's part: <what the user must do, decide, read or remember; "nothing" unless unavoidable, then why>
   Constraints: <rules, deps, style>; time cap: <N min>
   Done when: <the check that must pass, with the command>
   Report: STATUS, Claims, Evidence, ≤2500 chars
   Read it once as someone who knows nothing: whatever he would have to guess goes in. A follow-up is numbered the same way: where, what is wrong, what you expect. A brief too thin for its model is refused at launch.
```

Every other line of the manager prompt stays as it is.

## Part 3: the check at launch

New file `src/policy/worker.brief.ts`, called in `runPreToolUse` (`src/commands/hook.command.ts`) right after the worker governor, in the same `??` chain: `attempt("brief check", () => briefResult(input, process.env))`. It returns a `PolicyResult` like `opusResult` does: `{ decision: "deny", row: "unknown", cap: null, rule: "worker:brief", reason }`, or null.

It looks only at a launch where all of this is true; anything else → null:
1. `tool_name` is `Agent` or `Task`;
2. the caller is a manager's main session: no `agent_id`, and `env[HOST_SESSION_ENV]` is set or `isManagerAgent(input.agent_type)`;
3. the agent file is found: `<cwd>/.claude/agents/<subagent_type>.md`, else the user's Claude folder `/agents/<subagent_type>.md`. The name must match `/^[A-Za-z0-9_-]{1,64}$/`. Read at most 8 KB;
4. the agent edits files: its `tools:` line names Edit or Write, or it has no `tools:` line and `disallowedTools:` doesn't name both. The steward is left out (its brief is the owner's order);
5. `careOf(tool_input.model ?? the file's model)` is not `none`;
6. the brief has no line `Small job: <reason of at least 15 characters>`.

Then it refuses when a line is missing. Labels match at the start of a line, any case, also with `#`, `*`, `-`, `>` or bold around them:
- `Goal:`, `Own:`, `Done when:`: the label with something after it, on the same line or the next non-empty one;
- `Cases:`: the label, and at least two `→`, `->` or `=>` anywhere after it.

Reason: `claude-manager: this brief is too thin for a <haiku|sonnet> helper. It takes words literally and sees nothing of this chat. Missing: <Own, Cases>. Add each on its own line, e.g. "Cases: 1. <situation> → <expected result>; 2. …". A one-line job: add "Small job: <why>".`
For a model outside the families the word is `smaller` instead of the family.

And when nothing is missing but the brief is over 900 words, without a line `Why one brief: <reason of at least 15 characters>`:
`claude-manager: <N> words is too much for one <sonnet> helper; briefs this long came back wrong most of the time. Split it into one result per brief, move background to a file and name it, or add "Why one brief: <reason>".`

It fails open: an unreadable file never blocks a launch. It keeps no state: the same brief always gets the same answer, and each refusal names its way out, so it can't loop.

## Not now
- Rating first-try success in `workers stats`: it needs whole transcripts read. The manager counts it with its own script after a week of use and compares with 43%.

## Done when
Every rendered agent file carries the section for its model, a thin brief is refused in any project with a clear reason, and the follow-up rate is measured again.
