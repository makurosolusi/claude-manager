# Agents R&D: what production-grade subagent prompts look like (December 2026)

Status: research for the agents upgrade. Companion files: `agents.prompts.md`, `agents.new.md`, `agents.persona-ui.md`, `agents.tasks.md`.
Research date: 2026-12-02. Model generation at that date: Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 (Claude Code alias table in `RND/01-claude-code-agents-models.md`).

## 0. Where we stand today

Source: `src/roles/roles.presets.ts`, `src/roles/roles.render.ts`.

| Role | Words in prompt | What it has | What it lacks |
|---|---|---|---|
| manager | ~956 | Team roster, 6-step method, sleep mode, authority, brain, reminders, reply style, worker control | No do/delegate/ask decision rule, no brief template, no stop rule for repeated failures, no routing table for when each role fits, no rule to ask for evidence |
| architect, researcher, coder, reviewer, writer | 126–138 | One identity sentence, one task sentence, the shared report, script and rm rules | No method, no quality bar, no output contract, no stop or escalation rules, no tool guidance, no scope guard |
| steward, releaser | ~240–255 | Safety rules (backup, diff, never retag) | No step order, no fixed report shape |

Concrete defects found while reading:

1. **Read-only roles can't do what the prompt asks.** architect, researcher and reviewer are told to "write long details to a file and give its path", but architect and researcher have no Write tool, and reviewer is told not to modify files. They either drop detail or use Bash to write files. Fix: decide the report rule at render time from `canEdit(role)`, the same way `{{EDIT_RULE}}` already works.
2. **No report contract.** The manager can't parse a worker's state at a glance. There is no DONE/PARTIAL/BLOCKED line and no "Evidence" item, although Anthropic's best-practices page says to "ask Claude for *evidence*: the command it ran and its output".
3. **No scope guard.** Current models widen scope by default (see §2.3). Nothing tells workers to stay inside the brief.
4. **No grounding rule.** Nothing says "read before you claim" or "cite path:line" (except researcher).
5. **No stop rule.** Nothing stops a worker that loops. The owner's global rule 20 asks to stop after 2–3 failures on the same root cause.
6. **Descriptions are thin for routing.** Claude Code routes on `description`. Ours say what a role is but rarely when not to use it, so researcher, architect and the built-in Explore overlap.
7. **No per-role effort.** Claude Code now supports `effort` in agent frontmatter, and claude-manager doesn't set it.

## 1. Primary sources

| # | Source | Used for |
|---|---|---|
| S1 | Claude Code docs, Subagents: https://code.claude.com/docs/en/sub-agents | Frontmatter (`effort`, `maxTurns`, `memory`, `skills`, `isolation`, `background`), delegation by description, "use proactively", example code-reviewer, debugger and data-scientist prompts, the 15,000-token description budget |
| S2 | Claude Code docs, Best practices: https://code.claude.com/docs/en/best-practices | "Give Claude a check to run", ask for evidence, review against the spec and skip style, what subagents cost, the "old advice" table (no ALL CAPS, no "think harder", no "keep going") |
| S3 | Prompting best practices (covers Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2): https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices | Be explicit and give the why, parallel tool calls, overeagerness snippet, investigate before answering, no hard-coding to tests, how to steer subagent overuse |
| S4 | Prompting Claude Opus 5: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5 | Controlling subagent spawning, over-verification, scope expansion, verbosity, review prompts ("report everything, filter separately") |
| S5 | Prompting Claude Sonnet 5.5: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5 | Initiative and scope snippet, verification-on-coding snippet, effort calibration for agentic coding |
| S6 | Prompting Claude Haiku 5.5: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5 | Date plus search nudge for research, early stopping in long prompts, verification snippet |
| S7 | Effort: https://platform.claude.com/docs/en/build-with-claude/effort | Levels; `low` suggested "such as subagents"; per-model defaults (Opus 5.5 and Haiku 5.5 default `medium`, Sonnet 5.5 `high`) |
| S8 | Anthropic Engineering, How we built our multi-agent research system: https://www.anthropic.com/engineering/multi-agent-research-system | Brief = objective, output format, tools and sources, boundaries; scale effort to complexity; parallel subagents; rubric evaluation |
| S9 | Anthropic Engineering, Effective context engineering for AI agents: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents | "Right altitude", the smallest high-signal prompt, sections, few canonical examples, just-in-time context, condensed 1–2k-token subagent returns |
| S10 | Anthropic Engineering, Building effective agents: https://www.anthropic.com/engineering/building-effective-agents | Simplicity, orchestrator-workers, evaluator-optimizer, ground truth from the environment, stopping conditions |

Industry collections (secondary, for patterns and agent catalogues):

| # | Source | Takeaway |
|---|---|---|
| I1 | VoltAgent/awesome-claude-code-subagents: https://github.com/VoltAgent/awesome-claude-code-subagents (161+ agents, 10 categories, updated 2026) | Typical shape: frontmatter, role, checklists, "communication protocol", workflow phases. Read-only tools for reviewers and auditors. Model per role: opus for security audits, sonnet for coding, haiku for docs. Its QA, debugging and security categories are the most populated. |
| I2 | Claude Code docs example agents (S1): code-reviewer, debugger, data-scientist, db-reader | The vendor's canonical set includes a **debugger**. Its prompts are short (about 120–180 words) with "When invoked: 1…5" steps and a fixed output list. |
| I3 | Persona and avatar guidance (mixed-quality blogs): https://dev.to/mimicminds/designing-production-grade-avatars-for-ai-agents-games-business-and-robotics-213, https://www.lazarev.agency/articles/ai-chatbot-ui-design | A stylised robot or mascot rather than a photoreal human face (it sets the right expectations). One consistent character on every surface. The avatar must state role and tone. Always keep a text label. |

## 2. Findings

### 2.1 What a production subagent prompt contains

Merged from S1, S8, S9 and I1–I2. In order, and short:

1. **Identity and job** (1–2 lines): who you are, the one outcome you own, who you report to.
2. **Character** (1 line): working traits that change behaviour, for example "skeptical, evidence-first" for a reviewer. This is the useful part of a persona. Flavour text costs tokens and adds nothing.
3. **Scope boundaries**: what you do, what you never do, and which role does that instead.
4. **Inputs you expect** from the manager: goal, owned files, constraints, the done check, the report shape. Also what to do when one is missing.
5. **Method**: 4–7 numbered steps. "When invoked: 1… 2…" is the vendor's own pattern (S1).
6. **Quality bar**: a short checklist specific to the role.
7. **Tool guidance**: which tool for what, parallel reads, prefer specialised tools (S8: "prefer specialized tools over generic ones").
8. **Stop conditions and escalation**: when done, when blocked, the repeated-failure breaker, denied commands.
9. **Output contract**: a fixed first line plus a few labelled items. Condensed (S9: "1,000–2,000 tokens"). Evidence included (S2).

Target length is 300–900 words. S9's "smallest set of high-signal tokens" argues against the 2–5k-word prompts common in I1.

### 2.2 How descriptions drive delegation

- Claude routes on `description` plus the current context (S1). Descriptions must single out one agent, and all descriptions together share a **15,000-token budget** (S1).
- "Use proactively" raises automatic delegation (S1). Use it only where proactive use is wanted (reviewer after code, debugger on failures). Opus 5 already over-delegates (S4).
- Best shape: **what it does · when to use it · when not to (and who instead)**. The "not" clause removes overlap between researcher, architect and Explore.

### 2.3 Steering current models (Claude 5.x)

| Behaviour | Source | What goes in our prompts |
|---|---|---|
| Plain wording beats emphasis; ALL CAPS makes the model over-apply a rule | S2, S3 | No CRITICAL or MUST. Rules that can't bend go in hooks or the policy (we already have the policy). |
| Give the why | S3 | One short "because" on non-obvious rules (script rule, rm rule) |
| Scope creep and overengineering | S3, S4, S5 | Shared rule: "Deliver what was asked… don't add features, refactors, docs that weren't asked; mention instead" |
| Reports "done" without a real check (low or medium effort, Haiku and Sonnet) | S5, S6 | Coder and tester carry the vendor's verification paragraph |
| Over-verification on Opus | S4 | Don't add "double-check" lines to think-tier roles (manager, architect) |
| Over-delegation on Opus | S3, S4 | Manager gets the vendor's damping rule: delegate only sizeable independent work, never to verify its own work, keep spawn counts low |
| Hallucinating unread code | S3 | Shared grounding rule: read before claiming, cite path:line |
| Searches skipped at low effort or with long prompts (Haiku) | S6 | Researcher gets the training-cutoff search nudge. The date comes from the environment. |
| Review prompts that say "only high severity" under-report | S4 | Reviewer reports all correctness findings with severity, but skips style (S2: "a reviewer asked to find problems will always find something") |
| "think harder", "keep going", "don't be lazy" are obsolete | S2 | Not used anywhere |
| Parallel tool calls are steerable | S3, S8 | Shared rule: run independent reads and searches in parallel |

### 2.4 Orchestrator (manager) guidance

- A brief needs an **objective, output format, tools and sources, boundaries** (S8). Vague briefs caused duplicated work and gaps.
- **Scale effort to complexity**: a simple lookup is one agent and a few calls; only broad work fans out (S8). Cap delegation (S4).
- **Writer and verifier**: a fresh reviewer helps because it hasn't seen the reasoning; re-delegating the same task does not (S2, S4).
- **Ground truth from the environment** and stopping conditions (S10). Require evidence in reports (S2).
- Keep worker returns condensed so the manager's context stays clean (S9).

### 2.5 Model and effort per role

Claude Code frontmatter supports `effort: low|medium|high|xhigh|max`. It overrides the session level but not `CLAUDE_CODE_EFFORT_LEVEL` (S1). Model defaults: Opus 5.5 and Haiku 5.5 run at `medium`, Sonnet 5.5 at `high` (S7). Sonnet 5.5 for agentic coding: "medium for well-specified tasks, high for harder" (S5).

| Role | Tier (model) | Effort | Why |
|---|---|---|---|
| manager | think (opus) | none (inherit the session) | The owner controls the session effort |
| architect | think (opus) | high | Design quality pays off later; low call volume |
| researcher | basic (haiku) | medium (model default, so omit) | `low` skips searches and stops early (S6) |
| coder | work (sonnet) | medium | Well-specified briefs (S5); the manager raises effort or model for hard tasks |
| reviewer | work (sonnet) | high | Precision and recall matter (S4) |
| writer | work (sonnet) | medium | Prose with verification reads |
| steward | work (pinned sonnet) | medium | Small, strict edits |
| releaser | work (pinned sonnet) | medium | Strict command order; no reasoning depth needed |
| tester (new) | work (sonnet) | medium | Runs checks; at low it skips them (S5) |
| debugger (new) | work (sonnet) | high | Root cause is reasoning-heavy; the manager can raise it to opus |

Owner decision D2 in `agents.tasks.md` decides whether to ship `effort` at all.

### 2.6 Anti-patterns to avoid

- Long persona backstories inside prompts, which spend tokens and drift tone (S9).
- Severity filters in review prompts ("be conservative"), which hide real bugs (S4).
- "If in doubt, use tool X", which causes overtriggering (S3).
- Asking the model to write out its reasoning, which can now be refused as `reasoning_extraction` (S4, S5, S6). Ask for a short explanation instead.
- Verification loops through extra subagents (S4, S5).
- Overlapping agents that differ only by name. If a human can't pick between them, the model can't either (S9, on tools; the same applies to agents).
- One giant shared block repeated in every prompt. Keep the shared block under ~300 words.

### 2.7 Personas and avatars

- Agents are now presented as bots with a name, a face and a job (owner request; I3).
- Stylised robots with no human photoreal faces, so nobody expects human empathy (I3).
- One character per role, the same on every surface: list, detail, hierarchy, sessions and command palette (I3).
- The text label always stays next to the avatar. The avatar is decoration plus recognition, never the only signal (WCAG 1.1.1).
- No third-party or copyrighted characters (owner rule). Draw our own in inline SVG; no new dependency.

## 3. Conclusions that drive the plan

1. Rewrite the five thin worker prompts and give all workers a fixed structure: Identity, Character, Scope, Method, Quality bar, Stop and escalate. The output contract lives in one ~250-word shared block (`agents.prompts.md` §1).
2. Make the report rule depend on tools at render time (it fixes the read-only defect) and add a STATUS line with Evidence.
3. Extend the manager: a do/delegate/ask rule, a brief template, a routing table, damping on delegation, an evidence requirement and a failure breaker. Keep every sentence that tests pin today.
4. Rewrite descriptions as "does · use when · not for (→ who)".
5. Add two agents with strong evidence, **tester** and **debugger** (`agents.new.md`). Reject the rest.
6. Personas are UI-first (name, face, colour, one-liner). Prompts carry only a one-line working "Character".
7. Optional per-role `effort` in frontmatter (owner decision).
