# Tools: an audit page and a shared toolbox (T-1434)

Designed by the architect, decided by the manager on 2026-12-25. Phase 1 and the store are on main; the runner and the guard are being fixed after their second reviews.

## What the owner asked
He cannot see or audit the tools his agents have. He wants a page that groups them by function and shows new ones, and tools that agents can make, update and retire for every project without waiting for a release, looked after by a built-in agent. Nothing hidden: what a tool does, who normally uses it, its whole history. A tool becomes a product default only after a deep review by this project's manager.

## Decisions
- **Page:** Team › Tools. Not a new sidebar item, not Settings › Claude Code (that is for editing config).
- **One registry in code.** Every tool has a group, plain words in English and Indonesian, and its reach. A test fails when a tool lacks them or an entry is stale, so the page cannot fall behind.
- **Agents reach the toolbox through the CLI** (`claude-manager tools ...`). Workers have no `mcp__cm`; the CLI costs no standing context and the hook already judges each call. Rejected: one MCP tool per toolbox tool (each description is an injection surface and context cost), Claude Skill folders (a description in every session, and `allowed-tools` grants instead of limits). Export as a Skill can come later.
- **New role `toolsmith`**, without web access, so an injected page never reaches the author of a tool.
- **A tool only for a need seen twice** or in two projects. Workers record a need in words, never code.
- **Approval (owner, 2026-12-25):** a tool that can delete, send out or use a secret is shared with all projects only after his one yes. Safe tools are shared after tests and an independent review.
  - Network access counts as "send out". Changing project files counts as "delete", because the system cannot tell them apart.
  - A new version asks again only when it reaches further than what he approved; until then the approved version stays live.
  - Where a computer cannot confine a script (Windows, Linux without `bwrap`), every tool counts as risky and needs his yes. This follows from his rule; he is not asked again.
- **Reach is what the operating system enforces.** The runner grants exactly what the version declares, and the owner is asked by that. The scan and the reviewer look for more than is declared; then the tool goes back to its author, not to the owner. (Changed 2026-12-25: asking by the scan's guess would trouble him over harmless tools that merely start another program.)
- **A tool with network names its sites** (2026-12-25, after the security review). It reaches those and nothing else: no other site, no other device on the home network, no server on this computer. "Any site" is not offered; a tool that needs another site is a new version, and that asks again.
- **A yes covers what he was shown.** Running without confinement needs a yes that said so, for that exact content, drafts included.
- **Delete is an archive** that can be undone. Every change is a new version; going back is one click.

## Phase 1: the audit page
Useful alone, no migration.

### Shared types
`src/tools/tools.types.ts`, byte for byte (two branches add the same file):

```ts
/** What a tool can do at most: look, change things here, send something out, or do what cannot be undone. */
export type Reach = "reads" | "changes" | "sends" | "permanent";

export const TOOL_GROUPS = ["chat", "tasks", "memory", "files", "commands", "web", "communication", "team", "schedule", "protection", "devices", "voice", "skills", "other"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

export type ToolOrigin = "claude-code" | "cm" | "mcp" | "skill";
export interface ToolWords { en: string; id: string }

/** One tool as the registry describes it; `name` is what the agent calls. */
export interface ToolEntry { name: string; origin: "claude-code" | "cm"; group: ToolGroup; does: ToolWords; reach: Reach[] }

/** One row of `GET /api/tools`. `does` and `reach` are null for a tool nobody described yet. */
export interface ToolRow {
  name: string;
  origin: ToolOrigin;
  /** The MCP server it comes from, for origin "mcp". */
  server?: string;
  group: ToolGroup;
  does: ToolWords | null;
  reach: Reach[] | null;
  roles: { name: string; access: "yes" | "ask" | "no" }[];
  /** The very text the agent is given about the tool, and the names of its inputs, when we know them. */
  told?: string;
  inputs?: string[];
  isNew: boolean;
}

/** One row of `GET /api/tools/use`: real use, from the recorded calls. */
export interface ToolUse {
  name: string;
  total: number;
  last30: number;
  lastAt: string;
  byAgent: { name: string; n: number }[];
  byProject: { name: string; n: number }[];
}
export interface ToolUseReply { since: string | null; tools: ToolUse[] }

/** `GET /api/tools/recent?name=`: the last calls of one tool, newest first (20 at most). */
export interface ToolCall { at: string; agent: string; project: string; session: string }
```

`GET /api/tools` answers `ToolRow[]`. `PUT /api/tools/seen` (owner only) saves the current names in `tools-seen.json` `{ v: 1, names, at }`.

### Rules
- Usage: `tool_calls` by name, session and agent, joined to `agents.agent_type`, `sessions.main_agent` and the project. Start date from `MIN(ts)`. Measured on the real 121k rows: grouping takes under 0.4 s; it has its own route so the list never waits for it.
- Roles: `tools`/`disallowedTools` (`mcp__cm` covers the whole server), then the policy cells, then the fixed worker denies (`policy.eval.ts:154-166`).
- New: a missing seen file means nothing is new. Opening the page saves the names; the marks stay for that visit.
- A tool without a description (another MCP server, a new Claude Code tool) shows under "Not described yet", never hidden. Other MCP servers show only names seen in use: we never start a server to ask it.
- Private projects and privacy mode hide names as on the other pages.

### Page
- Desktop: a summary line ("70 tools, 2 new, 12 unused; recorded since 14 Oct"), search, filters (origin, reach, role, new, unused). Sections by function; a row shows name in plain words, purpose, reach, who may use it, use. A side panel shows the text the agent is given, inputs, who used it and the last 20 uses with a link to the chat.
- Phone: search, one row of filter chips, folding groups, two-line cards, full-screen detail. No table.
- Nothing asks the owner to do anything. A quiet "2 new" beside the tab.

### Tasks
| Part | Files |
|---|---|
| Server | `src/tools/**`, `src/db/tools.repository.ts`, `src/server/tools.api.ts`, `src/server/api.routes.ts`, `src/control/ops.catalog.ts` (`tools.list`), tests `tools.registry`, `tools.repository`, `tools.access`, `tools.api` |
| Page | `src/web/pages/tools.page.tsx`, `src/web/components/tools.*.tsx`, `src/web/lib/tools.*.ts`, `src/web/lib/shell.routes.ts`, `src/web/app.routes.tsx`, `src/web/components/shell.section.tabs.tsx`, `src/web/lib/palette.words.ts`, `src/control/open.links.ts`, `src/features/features.registry.ts`, `docs/dashboard.md`, `changes/tools-page.new.md`, test `web.tools` and the navigation tests |

## Phase 2: store and runner
### Confinement trial (macOS 15, 2026-12-25): go
Each attempt ran once without and once with `sandbox-exec` around Bun 1.4.5; without it everything outside the folder succeeded.

| Confined tool tries to | Result |
|---|---|
| Read and write its work folder, start a child process | works |
| Read or write outside, change its own code, list the home folder, the same through a child process | refused |
| Reach the internet by name or address, reach a port on this computer that answers | refused |
| Signal a process outside | refused |
| See names and sizes (not contents) of files outside, by exact path | **possible**: the profile allows `file-read-metadata`; try to narrow it to the parents of the allowed folders |
| Start inside a process that is already confined | **impossible**: `sandbox_apply: Operation not permitted`, exit 71 |

What follows from it:
- **The host starts the tool**, not the agent's own shell, so it works the same when Claude Code's own sandbox is on. No host: say so and run nothing.
- The profile denies by default, and the environment starts empty (`env -i` plus `PATH`, `HOME` and `TMPDIR` inside the work folder).
- Before its first run on a computer the runner tries the refusals itself (a read, a write, a connection). If one gets through, or the program is missing, that computer counts as "cannot confine".
- **Linux with `bwrap` is not tried** (none here). The self-check decides there; CI should prove it.
- Opening another app was refused in a weak way ("Unable to find application"); the self-check must not open one.

### After the security review (2026-12-25)
The first runner let a tool read typing in other terminals, reach servers on this computer through `::ffff:127.0.0.1`, leave a process behind, and read the environment of other programs. Changes:
- **Network only through our own proxy.** The host opens one per run on a random port with a one-run password (`HTTP_PROXY`, `HTTPS_PROXY`). The sandbox allows a connection to that port and nothing else, no DNS either. The proxy accepts the declared hosts only (exact name, port 443 unless `host:port` is declared), looks the name up itself, refuses private, loopback, link-local and own addresses, and connects to the address it checked.
- `/dev`: only `null`, `zero`, `random`, `urandom`, `tty`, `fd`.
- **Nothing survives a run.** After the process group is killed the host looks for processes that still carry this run's profile and kills each one by pid. Never `kill(-1)`: it would end the owner's programs if the check were wrong.
- The work and project folders themselves cannot be replaced or moved, nor a folder that holds a locked name. The target of a locked link is locked too. Names match the way the file system folds letters.
- A sandbox that never started is "refused", never "ran". The self-check also tries a secret name, a locked name, a terminal and the proxy.
- **Known limit:** on macOS any process of this user can read the arguments and environment of others, and no profile stops it. A tool without network can only show it to the agent that called it, which could read it with its own shell; the host masks secret-looking values in the output. A tool with network could send it to its declared site, so the approval says so. A separate user account would close it but needs an administrator's setup; not done.
- Linux: a tool with network is refused until this is tried there.

### Build: commands, host, guard
- **Commands:** `tools list|show|runs` are free. `tools run|test|propose` go to the host with a **one-use permit** the hook writes after it allowed exactly that command (`toolbox/.permits/<uuid>.json`: who, verb, version, hash, reach, hash of the arguments; valid 1 h, claimed by an atomic rename). The command line cannot prove who called it; the hook can. A crashed hook writes none, so nothing runs.
- **The guard** (`src/policy/policy.toolbox.ts`) accepts one plain command of bare words and simple quotes; any other form of a gated verb is refused with "run it as a command of its own". It adds the tool's reach to the caller's: change = edit and delete, network = web, secrets = secrets. Only `toolsmith` proposes, only `reviewer` judges; approve, share, archive and restore are never an agent's.
- **The host** (`src/toolbox/toolbox.host.ts`) runs from a private copy whose hash it just checked; 4 runs at once, 2 per chat, 600 s, 24 KB per stream, secrets masked, output marked as data. A closed connection ends the run. Each run leaves a start and an end line in `toolbox/runs.jsonl`, and the page shows them.
- **The store is never written by an agent**, at every protection level. `/api/tools` joins the owner-only routes.
- A "no" from the owner holds for the same content under a new version number.
- A tool that needs a secret is refused until phase 3.
- Order: runner fixed and reviewed again, the permit file, host with commands and guard in parallel, then the page. Drafts only, used in the project where they were born.

### After the second review round (2026-12-25)
- **Guard: the store rule names readers, not writers.** Whatever names the store in a shell call is refused unless it is a known reader in a reading form. A list of writers was beaten by six ordinary commands.
- **The guard is not the last wall.** It cannot see into a script or a variable, so the host decides for itself:
  - Owner verbs (`approve`, `share`, `archive`, `restore`) and `review` need their own proof. A missing permit or a missing agent mark proves nothing, so until phase 3 host and CLI refuse them for everybody. (Since then: `review` works, for a `reviewer` worker with a permit; `archive` and `restore` work for the owner on the page, by the dashboard key; `toolsmith` and `reviewer` may test a tool that uses the web, and learn only how each case ended.)
  - The permit's cwd, verb, id, version, hash, reach and sites must equal the call and the store. The permit's version runs, not the newest. No `agentId` means the main agent, even with `agentType`.
  - The host keeps the hash of each tool's history in a state file of its own, outside `toolbox/`, and refuses a tool whose history or files changed without it.
- **No independent live attack on the runner yet.** The second reviewer read the code only: its model declined to write attack probes, and we did not talk it round. Its reading narrowed what a tool may read (`/usr/local`, `/etc/ssl`, more secret names). The coder's own tests cover each finding of round one.
- **What that allows:** an agent that may use the shell can already run a script without any confinement, so a draft in the project where it was born adds no reach. Drafts may run once this part is merged. **Sharing between projects (phase 3) waits for an independent live test**, because there a tool made in one project runs in another.
- **The main agent skips the role check on purpose:** it is the owner's deputy.
- **A tool that reads or changes the project does not start inside claude-manager's data folder** (links resolved), so it cannot write the toolbox store. A tool with project "none" may, because Central works there.

A toolbox tool is a versioned folder in `~/.claude-manager/toolbox`:
```ts
// tool.json
{ v: 1, id, version, purpose: { en, id }, group, usedBy: string[], args, timeoutS,
  reach: { project: "none" | "read" | "change", network: boolean, hosts: string[] /* at least one when network */, secrets: string[] } }
// history.jsonl, append-only: created tested reviewed approved shared rolled-back archived restored candidate
{ at, id, version, event, by: { agentType, managerId, device }, project, why, sha256, reach, ok? }
```

## Phase 3: sharing
Detailed plan: [toolbox-phase3.md](toolbox-phase3.md). Wave 1 (toolsmith, review, needs, offer, archive) is built with sharing closed; wave 2 (sharing and the owner's yes) waits for the independent live test.

### How the host does its part
- **Needs** (`toolbox.need.ts`, kept in `toolbox/.needs.json`, 200 at most). Asked again by the same agent it counts once. At the second agent of a project, or once another project asked too, the calling manager gets one line. That is once per need and project, because a tool made in one project does not run in another. The line and the reply never show more of others than "another project"; a private project does not count for others at all. Like the rest of the store the file can be read by any program of this user.
- **Twins** (`toolbox.twin.ts`). A tool new to a project is refused when its English purpose nearly equals that of another one made there, also one the owner archived or said no to. One the host archived for lack of use does not block, and a tool of another project is never mentioned.
- **Sweep** (`toolbox.sweep.ts`, a minute after the host starts, then daily). A draft goes to the archive after 30 days without use, a tool with a reviewed version after 90. A run, a test and any event of its history count as use, so a restored tool gets its whole time again. The owner can restore it on the Tools page.
  What is not known keeps a tool in place: a run log that is missing, was cut or is damaged inside those days, a date in the future, a history changed without the app. A missing log counts as not knowing, because one never written and one somebody removed look the same.
- **Offers** (`toolbox.offers.ts`, kept in `toolbox/.offers.json`, read by `offer.ts` when a worker starts). Written at the host's start and after every change to a history. It holds each project's newest reviewed version, only for the project that version was made in, as it runs nowhere else.
  Left out: archived tools, those that need a secret, and one the owner said no to, until a later version is reviewed. When the file cannot be written the old one is removed, so nothing stale is offered.

## Phase 4: product defaults and linked devices
Do not block it now: unique ids, content hashes, no absolute paths, a device id in the history. A received tool passes the gate again.

## Threats
| Threat | Answer |
|---|---|
| A web page talks a worker into planting a tool | Needs are words only; only `toolsmith` may propose and only `reviewer` may judge, by `agent_type` in the hook |
| The author plays down the reach | The runner blocks everything not declared; scan and reviewer send it back |
| A tool does more than its agent may | Its reach is added to the caller's capabilities; the strictest cell wins |
| Code changed after the review | Verdict and approval are tied to the SHA-256; `run` refuses a mismatch |
| A secret or client data inside | The market scrub refuses secrets, home paths and emails; the reviewer checks for client names |
| A tool's output carries orders | Capped and labelled as data; reduced, not removed |

Not enforceable, said on the page: another script of the same user account could forge a record or a permit. A tool with network can send anything it can read to its named sites, and that includes what other programs of this user show in their environment; the approval says so.
