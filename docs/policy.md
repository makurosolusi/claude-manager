# Permission policy

```bash
claude-manager policy show                        # status, hook state and the per-role matrix
claude-manager policy apply balanced --dry-run    # preview the diff; drop --dry-run to apply
claude-manager policy apply balanced --scope project  # write .claude/settings.local.json instead
claude-manager policy apply balanced --dev-hook   # development only: allow a hook that runs from a source checkout
claude-manager policy set coder shell allow       # override one cell (allow, ask, deny or default)
claude-manager policy set-flag workers-ask-manager on|off   # see "Hierarchy"
claude-manager policy set-flag main-uses-agent-row on|off   # see "Your own session"
claude-manager policy set-flag handback-guard on|off        # see "Hand-back guard"
claude-manager policy audit --since 7d            # recent hook decisions (also --role, --decision, --limit)
claude-manager policy disable                     # revert the settings; `enable` turns it back on
```

`apply` takes `--yes` to skip the confirmation and `--accept-edits` to also start sessions in Accept edits mode. The hook (`claude-manager hook pre-tool-use`) denies a call it fails to check, for every row, and audits it as `hook-error:<stage>`. A missing or unreadable policy file is the exception: Claude Code's normal prompts apply. A shell command over 32,768 characters, or a path over 4,096, is denied before any check. Your own settings rules are kept.

## The matrix

The matrix is the only source of truth. Each row (a role, plus `main` for your own session and `unknown` for built-in and external agents) has one cell per capability, and each cell is Allow, Ask, Block (stored as `deny`) or Default (Claude Code decides). There are 12 capabilities:

| Capability | Covers |
|---|---|
| read, edit, test, shell, web | files, edits, test commands, other shell commands, web fetch and search |
| agents, mcp | launching subagents, MCP tools |
| git, push | local git; `git push`, publish, deploy and release |
| secrets | `.env*`, keys and credentials |
| control | stopping Claude or claude-manager, host and policy files, Claude Code's own config |
| delete | `rm -r` and other recursive deletes |

Presets are `strict`, `balanced` (recommended) and `autonomous`; they fill the cells per role. Every preset asks for push, control and delete and blocks secrets. Only you can set push, secrets, control or delete to Allow. The manager has Bash: Shell is Allow in Balanced and Autonomous, Ask in Strict.

The `releaser` row is the same in every preset: read, test, shell and git Allow, edit, secrets and control Block, push and delete Ask, everything else Default. An owner release order lifts its push; nothing lifts a Block. Shell Allow can still write files (redirects, `tee`, a build tool), so the edit Block does not make the releaser read-only; the role's prompt forbids editing source. Claude Code identifies an agent by name, so any agent called `releaser` gets this row. When you already have `~/.claude/agents/releaser.md` of your own, install skips the preset, the matrix has no `releaser` row and your agent runs as `unknown`; a custom role named `releaser` keeps its own row.

Rules the hook applies, in order:

- **A Block is never lifted.** No bypass, order, grant or overlay overrides a Block you set.
- **Bypass** turns Ask into Allow for main and manager sessions only.
- **Push Allow** alone is enough for `git push`; nothing else has to be set.
- **The session scratchpad** is auto-allowed for read and edit.
- **The strictest capability wins** when one command touches several.
- No `ask` rules are written to Claude Code settings, so the hook is the only gate. `rm -r` goes through the Delete column.

### Paths outside the project (`extraPaths`)

A read or edit outside the project (and outside the session scratchpad and `.claude/worktrees/`) is never Allow for a worker: it goes to its manager. A row's `extraPaths` lists globs that count as in-project for read and edit on that row. Globs start with `~/`, `/` or `**/`; `*` is one path segment, `**/` any directories, a trailing `/**` everything below. A dated backup next to a matching file (`<file>.bak-YYYY-MM-DD[-n]`) matches too.

**No row has any by default**, the `steward` included: it edits only inside the project. To let it maintain your CLAUDE.md files and memory everywhere:

```bash
claude-manager policy set-paths steward '~/.claude/CLAUDE.md,**/CLAUDE.md,**/CLAUDE.local.md,~/.claude/projects/*/memory/**'
```

**The risk:** those files are instructions that every later session in every project reads. A steward that is talked into a bad edit (by a web page, an issue or a file it read), or an agent the checks below can't see that runs under its name, can then steer all your other agents, and can read those files in every project. The edits leave a dated backup and an audit line, but nobody approves them first. Turn it off again with `policy set-paths steward none`.

Leave agents, commands and skills out: they run code (frontmatter hooks, tools, skill scripts). A stored list equal to the default of an earlier build is emptied once on upgrade; a custom list and an explicit `none` are kept, and a list you set now is never changed.

A row's `extraPaths` only apply while its agent is yours: `~/.claude/agents/<row>.md` must be a regular file, and there must be no other agents around. Any entry at all in `.claude/agents` of the project, the working directory, a folder above them, the main checkout of a git worktree or the managed folder turns them off, whatever the file holds, because any agent file can claim the row's name. So does one of those folders that is a symlink or can't be listed, and a project folder that isn't known. So does a `.git` file that isn't a worktree git made (a submodule, a relative or symlinked gitdir, a hand-written file), and a `CLAUDE_CONFIG_DIR` that `install` or `update` never ran with. They apply to workers only, never to the main session. An empty or absent folder is fine. Otherwise the call runs on the `unknown` row.

The cost: **a steward you gave paths doesn't work in a project that has agents of its own**, including one where you installed claude-manager at project scope. Send it those orders from another project. A hook can't see agents from `--agents`, from `--add-dir` or `/add-dir` folders, or from a folder you moved to with `/cd` and then left. `/add-dir` on a subfolder of the project loads that subfolder's agents too. Don't use those with folders you don't trust.

The worker's identity text says so: it shows the `unknown` row and a note that starts "Your row's permissions, and the paths outside the project". When `CLAUDE_CONFIG_DIR` is set, `~/.claude` in the globs, the user-scope agent file and the hard exclusions below all mean that directory instead.

These are never reachable through `extraPaths`, whatever the glob: secrets (`.env*`, keys, `.credentials.json*`, `~/.claude.json*`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.config/gh`, `~/.docker/config.json`, `.npmrc`, `.netrc`, `.pypirc`), `~/.claude/backups/**`, the agent files claude-manager installs (`~/.claude/agents/<role>.md`), anything under a `.git` directory, any `.claude` directory other than `~/.claude` (except a `CLAUDE.md` or `CLAUDE.local.md` directly in it), Claude Code settings (`.claude/settings*.json`, `.mcp.json`, `.envrc`; change them through the Settings API) and `~/.claude-manager/**` (control). Globs that reach everything (`/`, `~`, `**`, `~/**`, `/**…`) are refused. `~` is your real home. The target is matched after symlinks and `..` are resolved, so `~/.claude/CLAUDE.md/../settings.json` or a link at an allowed name pointing elsewhere is judged by where it really leads. The globs are compiled into the snapshot, so the hook does no glob parsing.

The steward row: read and edit Allow, shell Ask, secrets and control Block, push and delete Ask, everything else Default (its manager decides). The Policy page shows a row's globs under its name. Change them with the CLI or `PATCH /api/policy/rows/<row>` `{ "extraPaths": [...] }` (`[]` = none, `null` = the default, also none):

```bash
claude-manager policy set-paths steward '~/.claude/CLAUDE.md'   # quote it so the shell keeps ~
claude-manager policy set-paths steward none
claude-manager policy set-paths steward default                 # drops your list: none
```

`policy apply` keeps `extraPaths` (it resets only the cell overrides). In privacy mode the API sends a count instead of the globs; `"extraPaths": "previous"` with the etag of the last change undoes it without sending them. A preset install skipped because you have an agent of that name has no row, so setting it is refused.

## Hierarchy: worker, manager, owner

A worker's Ask becomes a deny that tells it to stop and report to its manager. This holds in bypass and while you sleep. Worker permission prompts never reach you, through either the `PermissionRequest --workers-only` hook or the host. They are all denied, also for a path in the row's `extraPaths`. Built-in agents (general-purpose, Explore, Plan) are workers too.

- **Manager grants.** A manager grants inside the delegation scope with `grant_worker`, or `claude-manager grant` in an interactive session (a reason and a risk check are required). The default scope is read, edit, test, shell, web, agents, git and mcp; push, secrets, control and delete are left out until you add them. Default length 2 h, at most 12 h unless you raise it, 24 h hard cap. A manager can never grant to itself.
- **Your own Allow.** The 24 h Allow you give on a worker row applies to that worker.
- **Identity.** At start (SubagentStart, SessionStart) every agent gets a block saying who it is, its project, its manager and where it reports.
- **Flag `workers-ask-manager`** (default on). Off sends a worker's Ask to you as in 1.x.
- **Your own session.** `main` is your session's row. Started as a role (`claude --agent manager`), it uses that role's row instead; `main-uses-agent-row off` keeps it on `main`.
- **Hand-back guard** (flag `handback-guard`, default on; API field `handbackGuard`). A manager sometimes ends its turn by asking you for something its row already allows, like "Should I push?" or "Boleh saya merge?". The guard maps the action words to caps. When every one of those caps is Allow, the Stop hook (`hook handback`) sends the manager back to work once, with "claude-manager: push is Allow for you in the matrix. Do it now and report the result; don't ask the owner." It never fires for an Ask, Block or default cap, a question with no action word, a worker, while you sleep, or twice in one turn. It also leaves alone anything you really have to decide: alternatives ("A or B", numbered options, a second question), a condition ("once", "if", "until"), a release, tag, publish or deploy, anything on production, and deletes. Each one is logged in the audit as `block` with the rule `handback:<caps>`.
- **Rules vs matrix.** Some of your CLAUDE.md lines can disagree with the manager's row, for example "don't push unless told" while push is Allow. The checked files are `~/.claude/CLAUDE.md` and the project's `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md`. A manager's session start then gets a short note (600 characters or fewer) that quotes each line and says the matrix only settles whether an action is permitted; every other rule still applies. Only lines that withhold permission count: rules about quality or content (secrets, failing tests, force-push) and lines that defer to the matrix are left out. `doctor` lists each line under "Rules vs matrix", and the Policy page shows a notice above the matrix. `GET /api/policy/conflicts` returns `[{file, line, quote, cap, cell}]`.

## Manager decisions

Managers record every call on a worker's permission need: granted, declined, did it myself, or passed to you. `decisions.jsonl` is append-only. `record_decision` and `grant_worker` need a reason and a risk check (reversible, outside the project, touches secrets, risk level). Workers can't write decisions, and forged entries are blocked.

```bash
claude-manager decisions list [--project] [--decision granted] [--limit 20]
claude-manager decisions add --worker coder --decision declined --reason "..." --risk low \
  --reversible yes --outside-project no --secrets no
```

The Policy page shows the same history in the **Manager decisions** card.

## Overlays and orders

An overlay is a time-limited Allow on one row and capability. Manager grants, your temporary Allows (**Allow for 24 hours**, with **Revoke now**) and sleep night cells are all overlays; `policy show` lists them with their expiry. An overlay never lifts a Block.

**Owner orders.** When you type an explicit command such as "push to origin", push and control are lifted for that main or manager session until the session ends or you revoke the order; there is no timer. The order also covers the workers that session sends (same session, host managers included), but only for the caps you named; a Block still holds, and each worker use is audited as `order-worker:<cap>` ("allow (your order)" in the dashboard). Bypass and your "Allow 24 h" overlays don't extend to workers this way. Questions, conditions, negations, pasted logs and quotes never count. A terminal order is honoured only when the transcript shows a human typed that exact prompt; host orders (dashboard, paired phone) are trusted and audited. Text claude-manager itself sends to a manager (notes, resumes, policy answers) starts with `[claude-manager]`, is recorded before delivery, and never orders or revokes anything. The prompt text is never stored. "Don't push" or `claude-manager orders clear` revokes; `claude-manager orders` lists them. Orders are removed when the session ends, and an order whose session shows no activity for 24 hours is pruned.

## Sleep mode

While you sleep, the manager keeps working and queues what only you may do; you read a private report in the morning.

```bash
claude-manager sleep on --until 07:00 --yes   # managers the host starts; --max-continues N sets extra turns (default 10)
claude-manager sleep on --all --yes           # every Claude Code session on this machine
claude-manager sleep status
claude-manager sleep report [--last]
claude-manager sleep off
```

Scope defaults to managers only; nothing is written to `~/.claude/settings.json`. `--all` writes `permissions.denyInsteadOfPrompting` there and wake restores it byte for byte. Continuations stop when the budget is paused. `install` and `update` refuse while asleep. The Policy page has a sleep card with wake chips and the morning report. Requirements: the policy on, a user-scope policy and Claude Code 2.1.319 or later.

## Host control and shell checks

Worker access to host control is denied and managers are asked, unless you ordered it. This covers stopping Claude, claude-manager, node or bun processes (`pkill`, `killall`, `kill` of a protected pid), `claude purge`, relaunching `claude` with looser permissions, dashboard API calls through `curl`, `wget` or fetch tools, and anything naming `~/.claude-manager` or Claude Code's config files. Agents may `kill` their own plain processes. Workers can never stop or message other agents.

- **Running claude-manager from source** counts like running the installed command. In or near a claude-manager checkout, `src/cli` through any runner (`bun`, `node`, `deno`, `tsx`, `npx` and others), after a directory change, through a `package.json` script, a glob, a variable or stdin needs control, unless the call is read-only. When the target can't be told, it counts. A relative `src/cli` after a `cd` counts in any project.
- **Session identity.** Setting `CLAUDE_CODE_SESSION_ID` or `CLAUDE_MANAGER_HOST_SESSION` inline needs control. Any other possible write to one (`+=`, `read`, `for`, `printf -v`, `export`, `unset`, `env -u`, `${X:=v}`) makes every claude-manager call in that command need control, even a read-only one. Reading the variable is fine.
- **Text counts too.** Words in a heredoc, `echo` text or a `grep` pattern are scanned like the rest of the command, so a command that only mentions a secret file or a settings path can be held back.

## Threat model

The policy limits an agent's mistakes and what untrusted text (web pages, issues, files it reads) can talk it into. **It is not a sandbox against a malicious project you trusted.** A project you trust in Claude Code can already run code through its own hooks, settings and scripts, and `claude -p` applies a project's settings without asking. Don't trust, or run `claude -p` in, a project you wouldn't run code from.

Hooks inherit variables a project sets in `.claude/settings.json`, so the installed hook doesn't take its policy from them, and on macOS and Linux it runs as `/usr/bin/env -u BUN_BE_BUN -u BUN_OPTIONS <binary> hook …`: those two would replace or precede the program. What is left:

- an invalid `BUN_JSC_*` variable stops Bun before the hook starts, and Claude Code then goes on without its decision;
- on Linux, `LD_PRELOAD` and the like load into `/usr/bin/env` itself (macOS drops `DYLD_*` there);
- on Windows there is no `env`, so `BUN_BE_BUN` and `BUN_OPTIONS` still apply;
- other uses of the binary (`mcp serve`, the command line) are not covered.

`doctor` warns about a hook still in the 2.2.0 form; `claude-manager install` or `update` rewrites it. It also runs the installed hook once (a Read of an over-long path, audited under session `doctor-check`) and fails when it gives no decision, because Claude Code goes on silently without a hook that can't start.

## Known limits

The classifier is a heuristic that reads command text. It is not a sandbox: it can miss a command written to get past it, and only an operating system sandbox closes that. Shell Allow lets an agent run arbitrary code. Not detected:

- a script that imports or spawns the CLI, and a file prepared by an earlier command;
- shell aliases and functions, and sourced files;
- command, file or variable names built at run time;
- what a `make` target runs;
- control and delete in `echo '…' >&s.sh; ./s.sh` and `printf -v c '…'; $c`, where the text is stored and then run.

Also not detected: `find -delete` and similar deletes outside `rm`, aliasing (a `cm` alias for claude-manager), a host held in a variable, kills through script files, `claude --model x purge`, curl proxies and DNS names that resolve to loopback, and extracting an archive in place without naming `.claude`. Workers can still reach you through Claude Code's own prompts when the hook isn't running, a tool isn't modelled, or your own `ask` rules match. Deploy and publish targets come from project files a worker can edit; an order covers the action, not the target.
