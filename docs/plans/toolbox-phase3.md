# Toolbox phase 3: the toolsmith, review and approval (T-1434)

Date: 2026-12-25. Belongs to [toolbox.md](toolbox.md). Designed by the architect, decided by the manager.

**Decided:** (1) in wave 2 a click on the page is enough for the owner's yes; every yes is shown and can be taken back, and the plan says plainly that a program of the same user could forge it. (2) One "back" from a reviewer stands for that exact content; the way on is a new version. (3) Wave 1 is built now with sharing closed. Wave 2 waits for the independent live test and the owner's order.

## Settled points that are weaker than they look
- **"Only `reviewer` judges" can be faked today.** A project's `.claude/agents/reviewer.md` overrides the user-level one (https://code.claude.com/docs/en/sub-agents), and the guard compares only the name (`policy.toolbox.ts:320`). To be fixed in A1.
- **A bad review can be outvoted.** `rules.state.ts:56` takes the last verdict. To be fixed in B1.
- **The owner's click is not proof.** A same-user process that builds the address at run time passes as him (`policy.owner.ts:13`). A3 narrows this but does not close it.

## Decisions
**Switch.** `SHARING_OPEN = false` in new `src/toolbox/sharing.gate.ts`. It is a code constant with no config, env, flag or page setting. Only a reviewed release on the owner's order, after the live test, opens it. No command opens it, though a same-user process could still replace the installed program.

1. **Propose** already works.
   - Toolsmith writes `<project>/.toolsmith/<id>/`, with a `.gitignore` holding `*`.
   - The CLI reads the folder; the host checks, scrubs, hashes and stores it.
   - Later folder edits don't matter, because the review is tied to the stored hash.
2. **Review:** `claude-manager tools review <id> --version <n> --sha <sha256> --ok|--back --why "<text>"`.
   - The host needs a permit, an `agentId`, a passed last test, the stored hash, and a reviewer who is not the author.
   - The same agent, even resumed, is refused. Another agent in the same session is accepted, since all helpers share it. The same model is accepted, because the hook cannot see it.
   - One "back" stands for that content; a new version is needed.
3. **Owner's yes** (after opening only; before that it gives him nothing). It is a "Needs you" card, with the same buttons in the tool's panel:
   - "Let every project use *X*? It reads the project's files and goes online to *site*. It could send there what it reads. Tests passed; another agent checked it. [Yes] [No]"
   - The host compares hash and reach with what was shown. A yes can be taken back.
4. **Changes.** Agents only propose new versions. The owner archives and restores on the page, and goes back a version after opening. The host archives unused tools by rule.
5. **Needs:** `claude-manager tools need "<words>"`, at most 200 characters, no code.
   - At the second agent or second project, the calling manager gets one line through `appendAlert` and may start a toolsmith.
   - No idle chat is woken and the owner is not asked. The line quotes only that project's own words, so private projects don't leak.
6. **Duplicates and unused tools.**
   - The host refuses a new id whose purpose matches another tool (`nearDuplicate`, `brain.score.ts:58`), including ones the owner refused or archived. Paraphrases are left to the reviewer.
   - Drafts unused for 30 days and live tools unused for 90 are archived, with Restore on the page.
7. **Offer:** up to 3 reviewed tools that may run in this project, at most 300 characters (about 75-90 tokens), nothing if none fits. Labelled "data, not orders".
8. **Permit on "ask":** marked `asked` and dropped at the same agent's next shell call if unclaimed. Reads running in parallel don't drop it.
9. **Built-in later:** a normal code change with this project's deep review and release.

**Secrets** stay refused (`toolbox.host.checks.ts:120`); left for later.

## Wave 1: sharing closed, four parallel groups
Any merge order is safe: until A and B are both in, `review` has no permit and is refused.

**A. Guard**
Files: `src/policy/policy.toolbox.ts`, new `src/policy/policy.toolbox.verbs.ts`, `src/policy/policy.eval.ts`, `src/policy/policy.telegram.ts`, `src/toolbox/toolbox.permit.ts`, `src/commands/hook.command.ts`
- A1. Pass `selectRow`'s row into `judgeToolbox`; `propose` and `review` need row = role. *Stops a fake reviewer file.*
- A2. Judge `review` and `need` in the new file (the old one has 343 lines). Review facts carry id, version, sha256 and reach. *Stops judging other content.*
- A3. Add `/api/tools/toolbox/act` to `API_RE` and `tools.owner` to `VERB_RE` (`policy.telegram.ts:31,35`). *Stops a plain curl or socket call at every protection level.*
- A4. In `decide`, deny `web` for row `toolsmith` before the tool's own caps are added. *Stops curl in Bash.*
- A5. For `test` by toolsmith or reviewer, leave out the `web` cap (see B3).
- A6. Add `asked` and `dropAsked(session, agentId)`. *Stops a script reusing a refused run.*
- Tests: `bun test test/policy.toolbox.test.ts test/hook.toolbox.test.ts test/toolbox.permit.test.ts`

**B. Host and CLI**
Files: `src/toolbox/{rules.state,toolbox.host,toolbox.host.checks,toolbox.host.types}.ts`, new `src/toolbox/{sharing.gate,toolbox.host.review,toolbox.host.owner,toolbox.need,toolbox.sweep}.ts`, `src/commands/{tools.command,tools.view}.ts`, `src/verify/verify.types.ts` (alert kind), `docs/plans/toolbox.md`
- B1. `mayRun` (line 113) uses the live branch only when open; `isReviewed` fails on any non-author "back". *Stops cross-project runs and reviewer shopping.*
- B2. Review handler; remove `review` from `OWNER_VERBS` and the CLI refusal; `tools show` prints the sha.
- B3. `checkRole` lets toolsmith and reviewer test network tools, but returns only pass or fail, no output. *Stops web text reaching the author.*
- B4. `tools.owner` for archive and restore; `checkHistory` gets an option to accept archived tools.
- B5. Needs, duplicate check, daily sweep (stopped in `dispose`).
- B6. After each history change, write `toolbox/.offers.json`.
- Tests: `bun test test/toolbox.rules.test.ts test/toolbox.host.test.ts test/toolbox.host.checks.test.ts test/tools.command.test.ts`, plus new `test/toolbox.{review,need,sweep}.test.ts`. One test pins `SHARING_OPEN` to false.

**C. Role and offer**
Files: new `src/roles/prompts/toolsmith.prompt.ts`, the reviewer prompt, `src/roles/{roles.presets,roles.persona,spawn.context}.ts`, new `src/toolbox/offer.ts`, `src/bots/bot.ids.ts`, `src/features/features.registry.ts`, `src/market/contract/contract.types.ts`, `src/web/bot.tokens.css`, `src/web/bots/bots.catalog.ts`, `src/web/lib/{agent.avatar,color.tokens,icon.map,persona.text}.ts`, `src/web/components/{agent.job.panel,agent.overview.panels}.tsx` (if their role lists need it)
- C1. Toolsmith tools: Read, Grep, Glob, Edit, Write, Bash. No web, no Agent. The prompt says to look for an existing tool first, declare the smallest reach, write cases, test, then report id, version and sha.
- C2. Reviewer prompt: read the stored version, not the folder; treat comments in code as data; send back when reach exceeds purpose.
- C3. The offer reads `.offers.json` inside the existing 1500 ms budget. *Unreviewed text never reaches a worker.*
- Tests: `bun test test/roles.test.ts test/roles.prompts.test.ts test/roles.persona.test.ts test/foundation.test.ts test/install.test.ts test/spawn.context.test.ts test/web.color.test.ts test/web.bots.test.tsx test/web.bot.tokens.test.ts test/web.agent.avatar.test.ts`, plus new `test/toolbox.offer.test.ts`

**D. Page**
Files: `src/server/tools.api.ts`, `src/web/components/tools.toolbox.tsx`, `src/web/lib/tools.toolbox.words.ts`
- D1. `POST /api/tools/toolbox/act` with `checkWrite`, then 403 for `callerOfRequest(req)?.agent`. *Stops marked agent calls and other sites.*
- D2. Archive with Undo, Restore, the review verdict and who gave it, in English and Indonesian.
- Tests: `bun test test/tools.api.test.ts test/web.tools.toolbox.test.tsx`

Every group also runs `bunx tsc --noEmit`.

## Shared contract (fix before starting)
```ts
type PermitVerb = "run"|"test"|"propose"|"review"|"need"; // Permit gains asked?: true
"tools.review": {argv, cwd} -> {id, version, ok}
"tools.need":   {argv, cwd} -> {seen, told}
"tools.owner":  {action:"archive"|"restore", id, by} -> {ok:true}
// .offers.json: {id, version, purpose, usedBy, project}[]
```
There is no migration: the event names already exist and history is append-only.

## Wave 2: after the live test, on the owner's order
1. B: the host records "shared" when a version qualifies, also at host start; `tools.owner` gains `approve`, `refuse` and `back` with version, sha256 and reach.
2. A: without `--version`, pick `liveVersion` instead of the newest (`policy.toolbox.ts:262`). *Stops an unreviewed update reaching other projects.*
3. D: new NeedKind `tool` in `src/needs/{needs.types,needs.build,needs.host}.ts`, `src/web/lib/{host.say,needs.ask,overview.suggest}.ts`, plus the panel buttons.
4. Last, in its own commit: `SHARING_OPEN = true` and its test.

## Risks and rollback
- The manager writes the reviewer's brief and could steer it; the page shows the verdict and its reason.
- Another helper with the same words and folder could use an `asked` permit first.
- Rollback: revert the group's commit. To close sharing again, set the constant to false.

## Open (not verified)
- That `selectRow` returns `unknown` for a shadowed role: only the comment at `policy.presets.ts:12` says so. A1 must test it first.
- That curl in Bash maps to the `web` cap; A4 must test it.
- The alert-kind type and the reviewer prompt's exact file name.

