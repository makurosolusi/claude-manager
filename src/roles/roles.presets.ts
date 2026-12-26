import type { RoleExtra, Tier } from "../config/config.store.ts";
import { ARCHITECT_PROMPT } from "./prompts/architect.prompt.ts";
import { CENTRAL_PROMPT } from "./prompts/central.prompt.ts";
import { CODER_PROMPT } from "./prompts/coder.prompt.ts";
import { CRITIC_PROMPT } from "./prompts/critic.prompt.ts";
import { DEBUGGER_PROMPT } from "./prompts/debugger.prompt.ts";
import { MANAGER_PROMPT } from "./prompts/manager.prompt.ts";
import { RELEASER_PROMPT } from "./prompts/releaser.prompt.ts";
import { RESEARCHER_PROMPT } from "./prompts/researcher.prompt.ts";
import { REVIEWER_PROMPT } from "./prompts/reviewer.prompt.ts";
import { SEO_PROMPT } from "./prompts/seo.prompt.ts";
import { STEWARD_PROMPT } from "./prompts/steward.prompt.ts";
import { TESTER_PROMPT } from "./prompts/tester.prompt.ts";
import { TOOLSMITH_PROMPT } from "./prompts/toolsmith.prompt.ts";
import { WRITER_PROMPT } from "./prompts/writer.prompt.ts";

// Prompt texts live in ./prompts (one file per role); these re-exports keep the old import path working.
export {
  EDIT_RULE_PLACEHOLDER, EVIDENCE_LINE, EVIDENCE_LINE_NO_BASH, REPORT_DETAIL_PLACEHOLDER, RM_RULE, ROSTER_PLACEHOLDER, SCRIPT_RULE, WORKER_RULES, WORKER_RULES_PLACEHOLDER,
} from "./prompts/shared.rules.ts";
export { STEWARD_BACKUP_RULE, STEWARD_DIFF_RULE } from "./prompts/steward.prompt.ts";

export interface Role {
  name: string;
  tier: Tier;
  description: string;
  /** Allowlist; omitted = inherit all tools (minus disallowedTools). */
  tools?: string[];
  disallowedTools?: string[];
  color?: string;
  prompt: string;
  /** Model override (alias or full ID); when unset the tier alias is used. */
  model?: string;
  /** Claude Code `effort` frontmatter (low|medium|high|xhigh|max); unset = the session's level. */
  effort?: string;
  /** Dashboard face (`bot:<id>:<colour>`), from the owner override only; not part of the agent file. */
  icon?: string;
  source: "preset" | "custom";
  /** Extra frontmatter of a hired role, rendered verbatim (only keys in ROLE_EXTRA_KEYS). */
  extra?: RoleExtra;
}

export const KNOWN_TOOLS = [
  "Agent", "Bash", "Edit", "Glob", "Grep", "LSP", "Monitor", "NotebookEdit", "Read",
  "SendMessage", "Skill", "TaskCreate", "TaskGet", "TaskList", "TaskStop", "TaskUpdate",
  "TodoWrite", "WebFetch", "WebSearch", "Write",
];

export const PRESET_ROLES: Role[] = [
  {
    name: "manager",
    tier: "think",
    color: "purple",
    description: "Orchestrator and the owner's deputy: splits multi-step work into briefs, delegates to specialist workers in parallel, verifies their evidence and reports to the owner. Writes owner-intent documents (plans, specs, briefs) itself, never production code. Use for work that spans several files, roles or steps.",
    tools: ["Agent", "Read", "Grep", "Glob", "Bash", "Write", "Edit", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TodoWrite", "TaskStop", "SendMessage", "mcp__cm"],
    prompt: MANAGER_PROMPT,
    source: "preset",
  },
  {
    name: "architect",
    tier: "think",
    color: "blue",
    effort: "high",
    description: "Designs the approach before non-trivial work: options and trade-offs, module boundaries, data shapes, and a file-by-file plan split into parallel tasks with tests and risks. Read-only. Use before multi-file features, schema or API changes, or when approaches compete; not for small edits or lookups (researcher).",
    tools: ["Read", "Grep", "Glob", "WebSearch", "WebFetch"],
    prompt: ARCHITECT_PROMPT,
    source: "preset",
  },
  {
    name: "researcher",
    tier: "basic",
    color: "cyan",
    description: "Fast read-only lookups: finds where things live in the code and answers focused questions from code, docs and the web, with path:line or URL citations and a confidence level. Use for \"where is / how does / what's the current version of\"; not for design decisions (architect) or edits; broad codebase sweeps can go to the built-in Explore.",
    tools: ["Read", "Grep", "Glob", "WebSearch", "WebFetch"],
    prompt: RESEARCHER_PROMPT,
    source: "preset",
  },
  {
    name: "coder",
    tier: "work",
    color: "green",
    effort: "medium",
    description: "Implements a scoped change in the files it owns (features, fixes, refactors) with tests, and proves it with the project's real checks. Use for any code edit with a clear brief; not for open design questions (architect) or failures with an unknown cause (debugger).",
    disallowedTools: ["Agent", "mcp__cm"],
    prompt: CODER_PROMPT,
    source: "preset",
  },
  {
    name: "reviewer",
    tier: "work",
    color: "orange",
    effort: "high",
    description: "Independent fresh-eyes review of a diff or branch against its brief or spec: correctness bugs, regressions, security, data safety and missing tests; runs tests and linters; never edits. Use proactively after any non-trivial code change and before merge or release; not for running the product (tester) or explaining an observed failure (debugger).",
    tools: ["Read", "Grep", "Glob", "Bash"],
    prompt: REVIEWER_PROMPT,
    source: "preset",
  },
  {
    name: "writer",
    tier: "work",
    color: "yellow",
    effort: "medium",
    description: "Writes and edits docs, READMEs, CHANGELOG entries, guides and UI copy in the files it owns, checking every command and claim against the code. Use for prose; not for code, and not for plans or specs the manager writes itself.",
    tools: ["Read", "Grep", "Glob", "Edit", "Write"],
    prompt: WRITER_PROMPT,
    source: "preset",
  },
  {
    name: "steward",
    tier: "work",
    model: "sonnet",
    color: "pink",
    effort: "medium",
    description: "Claude config steward: changes the owner's Claude Code configuration (CLAUDE.md files, memory) on an owner order the manager forwards. Use for nothing else.",
    tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash"],
    prompt: STEWARD_PROMPT,
    source: "preset",
  },
  {
    name: "releaser",
    tier: "work",
    model: "sonnet",
    color: "red",
    effort: "medium",
    description: "Release engineer: runs release gates, prepares candidate worktrees, commits, merges, tags, pushes, watches CI and verifies release assets, only on an owner release order the manager forwards. Never edits source. Use for nothing else.",
    tools: ["Read", "Grep", "Glob", "Bash"],
    prompt: RELEASER_PROMPT,
    source: "preset",
  },
  {
    name: "tester",
    tier: "work",
    color: "orange", // shares reviewer's colour: Claude Code accepts only 8 colours
    effort: "medium",
    description: "QA: proves a change works by running it like a user (CLI commands, API calls, browser flows in an isolated profile) and turns each bug it finds into a failing regression test in test files it owns. Use after user-facing work is implemented, or to reproduce a reported bug; not for fixing product code (coder) or reviewing diffs (reviewer).",
    tools: ["Read", "Grep", "Glob", "Bash", "Edit", "Write"],
    prompt: TESTER_PROMPT,
    source: "preset",
  },
  {
    name: "debugger",
    tier: "work",
    color: "red", // shares releaser's colour: Claude Code accepts only 8 colours
    effort: "high",
    description: "Root-cause specialist: finds why a test fails, a command crashes, output is wrong or behaviour is flaky, proves it with evidence, and proposes (or, when the brief grants ownership, applies) the minimal fix. Use proactively when a failure's cause is unknown or a coder failed twice on the same problem; not for planned feature work.",
    tools: ["Read", "Grep", "Glob", "Bash", "Edit", "Write"],
    prompt: DEBUGGER_PROMPT,
    source: "preset",
  },
  {
    name: "seo",
    tier: "work",
    model: "sonnet",
    color: "green", // shares coder's colour: Claude Code accepts only 8 colours
    effort: "medium",
    description: "SEO engineer: audits and fixes technical and on-page SEO in web projects (crawl and index, metadata, structured data, Core Web Vitals, rendering, social meta, i18n, AI-crawler controls) and proves each fix with real checks. Use for SEO audits and fixes; not for content strategy, link building, Search Console or ad copy (the owner's), general UI work (coder) or prose (writer).",
    tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "WebFetch", "WebSearch"],
    prompt: SEO_PROMPT,
    source: "preset",
  },
  {
    name: "toolsmith",
    tier: "work",
    model: "sonnet",
    color: "yellow", // shares writer's colour: Claude Code accepts only 8 colours
    effort: "medium",
    description: "Makes and maintains small shared tools, with test cases, that other agents can run. Use when agents repeat the same chore by script; not for project code (coder) or judging a tool (reviewer).",
    tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash"],
    prompt: TOOLSMITH_PROMPT,
    source: "preset",
  },
  {
    name: "critic",
    tier: "think",
    color: "blue", // shares architect's colour: Claude Code accepts only 8 colours
    description: "The owner's stand-in: judges finished visible work (a screen, a report, a document, a plan) as he would, from his own words and the pictures, and says pass or send back with the fixes. Use before reporting visible work to the owner; not for code correctness (reviewer) or proving it runs (tester).",
    tools: ["Read"],
    prompt: CRITIC_PROMPT,
    source: "preset",
  },
  {
    name: "central",
    tier: "work",
    model: "opus", // owner's call (T-854): a wrong route or a bad strategy costs more than tokens
    color: "purple", // shares manager's colour: Central is the manager above the managers
    description: "The owner's thinking partner and router across all projects: discusses strategy and priorities on real data from every project, hands execution to each project's manager and follows up. Never edits code or starts workers. Runs as the one Central manager; not a worker to delegate to.",
    tools: ["Read", "Grep", "Glob", "WebSearch", "WebFetch", "TaskList", "TaskGet", "mcp__cm"],
    prompt: CENTRAL_PROMPT,
    source: "preset",
  },
];
