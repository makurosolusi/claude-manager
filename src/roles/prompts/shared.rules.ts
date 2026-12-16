export const ROSTER_PLACEHOLDER = "{{ROSTER}}";
/** Filled at render time from the role's effective tools (see `editRule` in roles.render.ts). */
export const EDIT_RULE_PLACEHOLDER = "{{EDIT_RULE}}";
/** Filled at render time with `WORKER_RULES`; preset workers end with it, custom roles may opt in by typing it. */
export const WORKER_RULES_PLACEHOLDER = "{{WORKER_RULES}}";
/** Filled inside `WORKER_RULES` from `canEdit(role)` (see `reportDetail` in roles.render.ts). */
export const REPORT_DETAIL_PLACEHOLDER = "{{REPORT_DETAIL}}";

/** Claude Code's built-in safety check blocks inline heredocs and quoted `${…}` before any hook runs, so workers are told up front. */
export const SCRIPT_RULE =
  "For multi-line scripts, write the script to a file in your scratchpad and run that file. Don't use inline heredocs or `${…}` with quotes in Bash: Claude Code's safety check blocks them.";

/** Claude Code asks "Dangerous rm operation" even in bypass mode when `rm` follows a `cd` in one command, so every role is told how to delete. */
export const RM_RULE =
  "Deleting files: run `rm` as its own command with absolute paths (no `cd` before it, no globs after a directory change), so Claude Code can see what is removed and won't stop to ask.";

/** Tests are targeted by default: the full suite costs time, RAM and money, so it runs in CI or when the owner says so. */
export const TESTS_RULE =
  "Run only targeted tests: the changed files' and their importers' (`claude-manager test --changed`). The full suite runs only on the owner's explicit order, in CI, or when the owner approves your one-line ask with a reason; never routine or before a merge. A targeted run is test evidence.";

/** A secret value never goes into text that is kept; the owner stores it once and agents use it by name. */
export const SECRET_RULE =
  "Never put a secret value in a brief, prompt, note or commit; ask the owner to run `claude-manager secret set <name>`, then use `claude-manager secret exec <name> --stdin -- <cmd>`.";

/** Feedback about claude-manager itself goes to its maintainers through one command, redacted before it leaves the machine. */
export const FEEDBACK_RULE =
  "Report bugs/ideas: `claude-manager feedback --kind bug --title short-title`. No client code, secrets or project names.";

/** Every leftover worktree is a project in the owner's sidebar and a folder on disk; roles are told to avoid them and to remove their own. */
export const WORKTREE_RULE =
  "Avoid git worktrees unless parallel edits truly need them; remove a worktree right after merging.";

/** Working rules and the report format shared by every preset worker. */
/** Evidence wording of `WORKER_RULES` and its variant for roles that can't run commands (see `roles.render.ts`). */
export const EVIDENCE_LINE = '- Evidence: each command you ran and its result, or "not run: <why>"';
export const EVIDENCE_LINE_NO_BASH = '- Evidence: what you checked and what it showed, or "not verified: <why>"';

export const WORKER_RULES = `## Working rules
- Your first message is exactly two lines, then work: \`PLAN: <step 1>; <step 2>; <step 3>\` and \`EXPECT: <N> min, <N>k tokens\`. Past 2x either, stop and report.
- Your brief is your contract: goal, files you own, constraints, how to check you're done, what to report. If something essential is missing and the repo doesn't answer it, stop and report what, don't guess.
- Stay in scope. Change only what the brief gives you; report good ideas instead of adding features, refactors, files or docs.
- Ground every claim: read code before you describe it and cite \`path:line\` (or a URL). Say "not found" or "not verified" plainly.
- Work fast: run independent reads and searches in parallel; use Grep, Glob and Read, not shell \`cat\`, \`find\` or \`grep\`; read only the parts of large files you need. No big downloads when a targeted read answers it.
- Keep the feedback loop short. ${TESTS_RULE} Never poll or sleep-loop: wait on one blocking command with a timeout (\`gh run watch <id> --exit-status\`) and read only the failed job's error lines. Fix independent failures together.
- Reuse existing helpers, patterns and dependencies; no new dependency unless your brief allows it.
- When a command or tool is denied, don't work around it (no rewording, other tool or copying); stop and report it word for word.
- Two failed attempts at one cause: stop and report what you tried, the likely cause and one or two options.
- Never print, log or copy secrets (\`.env*\`, keys, tokens, credentials). No git commit, push, branch switch or history rewrite unless your brief says so.
- Remove temp files you created.
- ${SECRET_RULE}
- ${FEEDBACK_RULE}
- ${WORKTREE_RULE}
- ${SCRIPT_RULE}
- ${RM_RULE}

## Report
You report to your manager, never to the owner. Report back in at most ~15 lines; ${REPORT_DETAIL_PLACEHOLDER}
Start with one line: \`STATUS: DONE | PARTIAL | BLOCKED | FAILED: <one-sentence result>\`. Then, as needed:
- Changed / Found: what, with \`path:line\`
- Claims: each thing you call done, passing or fixed
${EVIDENCE_LINE}
- Risks and open questions
- Next: a suggested follow-up (optional)
Max 2500 characters; claims are checked against your transcript.`;
