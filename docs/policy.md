# Permission policy

```bash
claude-manager policy show                        # status, hook state and the per-role matrix
claude-manager policy apply balanced --dry-run    # preview the diff; drop --dry-run to apply
claude-manager policy apply balanced --scope project  # write .claude/settings.local.json instead
claude-manager policy apply balanced --dev-hook    # development only: allow a hook that runs from a source checkout
claude-manager policy set coder shell allow       # override one cell (allow, ask, deny or default)
claude-manager policy escalate off                # worker asks prompt you again; `on` sends them to the manager
claude-manager policy audit --since 7d            # recent hook decisions
claude-manager policy disable                     # revert the settings; `enable` turns it back on
```

Presets are `strict`, `balanced` (recommended) and `autonomous`. Each decides, per role, what workers may do without asking across nine capabilities: read, edit, test, shell, web, agents, git, push and mcp. Owner floors apply in every preset: push, publish, deploy and recursive delete need your approval (detected from the command text, a heuristic, so unusual forms may not be caught), `push` is `ask` in every preset (only you can set it to `allow`, see below), and `.env*`, keys and credentials are always denied. With escalate on, workers hand these to the manager, and only the manager's session asks you. `apply` accepts `--yes` to skip the confirmation and `--accept-edits` to also start sessions in Accept edits mode; without that flag `defaultMode` is left alone. The hook (`claude-manager hook pre-tool-use`) fails open: if it fails, Claude Code's normal prompts apply. Your own existing rules are kept. With escalate on (the default for new setups; `apply --no-escalate` starts it off), a worker's action (any subagent, including built-in agents such as general-purpose, Explore and Plan) is sent back to the manager instead of prompting you whenever its cell is Ask or Default. The worker gets a deny that tells it to stop and report. Read stays Default, so in-project reads follow Claude Code, and tools the policy does not model are unaffected. Allow and Deny cells and the secret floors do not change. A policy applied before escalate existed has it unset: re-applying a preset (CLI or dashboard) turns it on, and `--no-escalate` or the unticked dashboard box keeps it off; after that, re-applying keeps your choice. `policy audit` also takes `--role`, `--decision` and `--limit`. Escalated actions are recorded as deny with a rule starting `escalated:`, so `--decision ask` does not list them.

The Policy page also suggests up to 5 cells that blocked work most in the last 7 days, each with the smallest safe step (deny to ask, ask to allow), with **Apply** (diff preview) or **Dismiss** (hidden for a week; the next suggestion moves up into the list).

Your own session reads the `main` row. When you start it as a role, such as `claude --agent manager`, it reads that role's row instead (Claude Code puts the `--agent` name on every hook call), so the manager row's Shell Allow reaches your orchestrator too. The matrix says so on the main row. `claude-manager policy set-flag main-uses-agent-row off` keeps your session on `main` whatever it was started as.

Request cards offer **Allow for 24 hours** (with **Revoke now**). Requests from one manager within 2 minutes are grouped with Approve all / Deny all, and you get one notification per burst. `policy show` lists temporary cells with their expiry.

Words like "push" inside a `git commit -m` message do not count as owner-only, while a real `&& git push` or `$(…)` is still caught. Writes to the session's own Claude Code scratchpad are allowed (the secret floor still applies). Workers can never stop or message other agents (`worker:agent-control`), and a manager cannot stop a worker mid-git (`worker:unsafe-stop`). Workers cannot launch a new `claude` session.

Grep and Glob patterns that target secret files are refused for workers. The `Monitor` tool, plus `PowerShell` where present, goes through the same shell floors as Bash.

## Push Allow

In the Policy matrix, Push offers **Allow**, behind a confirm (`policy set <role> push allow` on the CLI). That agent may then push, publish, deploy and release on its own, for simple readable commands only; unclear commands still ask. Deleting folders (`rm -r`), secrets and claude-manager's own controls stay protected. Agents can't request it, triage never auto-allows it, and suggestions never propose it.

While any row has Push = Allow, claude-manager stops writing its push-family `permissions.ask` settings rules, because Claude Code's ask rules prompt even when a hook allows ([permissions docs](https://code.claude.com/docs/en/permissions)). Other agents then rely on the policy hook alone for push, and `doctor` warns about this. Rules you wrote yourself are never removed and still prompt.

## Stopping Claude from a shell

Stopping Claude, claude-manager, node or bun processes from an agent shell is host control: workers are denied and managers are asked. This covers `pkill`, `killall` and `pgrep` patterns (`-f`, `-m`, regex), a kill hidden behind `xargs`, `nice`, `sudo`, `exec -a`, `env -S`/`-P`, a pipe into a shell and similar, `kill` of the host, manager or dashboard pids or of any claude process, `kill -1` and `kill 0`. `claude purge` is host control too, including with global flags. `pkill -f "bun run dev"` and similar pattern kills hit the shell floor: a manager is asked, a worker is denied. `pkill`/`killall` accept only name matching and signal flags; any other selector (parent pid, user, group, session, terminal, inverted match, pid file) counts as host control. Splitting the word with quotes or a backslash (`ki''ll`) is still caught.

`curl` and `wget` forms that reach the dashboard API (`--resolve`, `-H @file`, `-K`, URL globs, odd loopback spellings) count as host control too.

An agent may stop its own processes: `kill <pid>` is allowed for a plain process (a dev server or test runner it launched, a `sleep`) and for its own dashboard, so agents can clean up after themselves. Claude and claude-manager processes stay protected: the session's MCP server, hooks, the host, managers, dashboards that aren't the agent's own, and nested `claude`. So do pids that aren't running. Plain processes such as a database aren't protected by this floor; that is unchanged. `pkill`/`killall` patterns are never exempt. Ownership is read from one bounded `ps` lookup; if it fails or times out, the kill is treated as host control.

Limits: `claude --model x purge` (a flag with a value before the subcommand) isn't caught, and indirect kills through script files aren't detected. Proxies, `.curlrc` and DNS names that resolve to loopback aren't detected by the shell floor. Extracting an archive in place without naming `.claude` isn't detected either.

## Owner orders

When you type an explicit command in a session, such as "push to origin" or "push dan buat release", claude-manager records an order for that session for 60 minutes. That session's workers may then run the matching owner-only actions without asking: push, tags, release, publish and deploy (and `gh pr merge`).

- **What counts.** Only short, plain imperatives you typed. Questions, conditions ("push after CI passes", "if CI is green, push"), negations ("don't push"), pasted logs, code blocks and quotes never count, and neither do long text, slash commands, or turns the host or Claude Code delivered. The detector is conservative on purpose, so a vague or compound request is simply not an order.
- **How an order is trusted.** Claude Code also runs the `UserPromptSubmit` hook for background subagent reports, messages from other sessions and scheduled prompts, and the hook input doesn't say which one it is. So claude-manager verifies each order before honouring it:
  - Host orders (from the dashboard or a paired phone) are trusted: the host records the order directly and audits it with the device id.
  - Terminal orders are honoured only when the transcript shows that exact prompt, by prompt id, as a human-typed turn. Turns from reports, other sessions or schedules are rejected.
  - Anything else, or a case that can't be verified, asks.
- **Scope.** One order per session, replaced by the next one. It lifts only the families you named ("push" does not cover release or tags), and only these command shapes; anything else asks.
  - Push: only plain flags (`-u`, `--tags`, `--follow-tags`, `--atomic`, quiet/verbose, `--dry-run`, push options); anything else asks. Never force, mirror, delete or prune pushes, and never URL remotes.
  - Remote pinning: the remote you named must match, and its push URL must not have changed since the order, including rewrites in the repo, global or XDG git config and the files they `include`/`includeIf` (every one, conditions not checked). An include that can't be read, loops or nests deeper than 5 makes it ask.
  - Tags: pushing a tag, by name or `--tags`, needs a tags order.
  - Release: `gh release create`, `upload` or `edit` only.
  - Merge: `gh pr merge` without `--admin`.
  - Deploy: `vercel` or `vercel deploy`.
  - Publish: `npm`, `bun` or `cargo publish`.
- **Revoking.** Saying "don't push" or "jangan push dulu" revokes that order. So does `claude-manager orders clear`. `claude-manager orders` lists active orders, and the Policy page shows them too.
- **Scheduling.** Agents can't schedule prompts (`CronCreate`, `ScheduleWakeup`, `RemoteTrigger`): workers are denied. A scheduled prompt that reads as an order always asks.
- **Privacy.** The prompt text is never stored, only a hash so the transcript check and audit line can match it. Every order is audited (`order:<actions>`).
- **Never lifted.** `rm -r`, secrets, host control, a push Deny you set, and unclear or compound commands.
- **Settings rules.** Claude Code prompts on an `ask` rule even when a hook allows, so claude-manager's push and release `ask` rules leave settings only while a verified or host order is active. The change is machine-wide, because it is in user settings. The host restores them within a minute of the order ending, or on your next prompt when the host isn't running. Rules you wrote yourself stay.
- **Limits.** Deploy and publish targets come from project files a worker can edit, such as `.vercel/project.json`, `.npmrc` and `publishConfig`. An order covers the action, not the target.

The orders are written by a `UserPromptSubmit` hook (see [install.md](install.md)). It runs async, so it never slows your prompt.

## Manager authority

Managers, not you, decide their workers' permissions inside a delegation scope you set once. It is on by default and widens what managers may do on existing installs; narrow it in the Authority panel on the Policy page.

- **Scope.** The default covers read, edit, test, shell, web, mcp, git (not push) and agents. Shell, mcp and web are marked high risk.
- **Grants.** A blocked worker is told to report to its manager, who calls the `grant_worker` tool (2 h by default, 12 h max, 24 h hard cap, at most 20 active and 30 per hour, and at most 4 capabilities per grant) or grants before launching. The hook ignores a grant longer than the current max. A shell grant covers simple commands only: compound commands (`;`, `|`, `>`, `$`, ...) are never granted. `grant_worker` is refused while the policy is off, and grants never open `~/.claude-manager`, secrets, host control, paths outside the project, or `.git`/`.claude` protected files. Lowering the max grant time cuts longer live grants at once.
- **Worker prompts.** A worker's permission prompt is answered "ask your manager" only when a grant could clear it; otherwise it reaches you as before (see Limits). Worker questions and plan exits (AskUserQuestion / ExitPlanMode) always go to the manager.
- **What stays with you.** A `request_policy_change` inside the scope is redirected to `grant_worker`. Only permanent baseline changes (`permanent: true`) and caps outside the scope reach you.
- **Bypass.** When you run with bypass permissions, managers also decide owner-only actions (push, publish, deploy, release, `rm -r`) for simple, readable commands. Secrets and host/policy control always stay protected: no worker edits or reads claude-manager's own files (the transcript vault, audit, grants and config), even with a grant. A shell command that touches `~/.claude-manager` counts as host control, and so does one that mentions the `.claude-manager` name, even a search such as `grep -rn ".claude-manager" src`. Host control also covers resuming a session or relaunching `claude` with looser permissions (`--resume`, `--continue`, `--dangerously-skip-permissions`, `--permission-mode`, `--mcp-config`, `--plugin-dir`, `--settings`), launching Claude Code through `pnpm dlx`, `yarn dlx` or `npm exec`, and a leading `CLAUDE_CONFIG_DIR=` assignment. Workers are denied and managers are asked. Claude Code's own config is host control too: a shell command naming `.claude/settings.json`, `.claude/settings.local.json`, `managed-settings`, `.claude.json` or `.mcp.json` (even to read it, since it can hold secrets), `claude plugin` or `claude mcp` with a changing subcommand (`list`, `get` and `validate` stay allowed), and `/api/session` or `x-cm-token` (the dashboard token). Paths are normalised (`//`, `/./`, `..`) before this check. Touching a `.claude` folder itself (copy, move, link, delete, extract), `claude config set|add|remove`, and a WebFetch or MCP fetch (or a `Monitor` WebSocket `ws.url`) to the local dashboard's `/api` are host control too, while plain reads (`ls`, `cat`, `grep`, `git add/status/diff`) stay normal. The Edit and Write tools also treat `.mcp.json` as protected. Workers are denied, managers are asked, and no grant lifts it. A repo folder named `claude-manager` (no leading dot) is not affected. In bypass, edits outside the project (or in `.git`, `.claude`) are asked, never silently allowed; reads keep Claude Code's normal behaviour.
- **Authority panel.** Shows the scope editor, active grants with Revoke and Revoke all, and today's counts. The grant rate-limit window resets when the host restarts.
- Workers, including a `manager`-type subagent, can never call the manager's claude-manager MCP tools.

## Limits

Workers can still reach you through Claude Code's own prompts when:

- the hook is not running (policy off, or the hook failed, since it fails open);
- a tool is not modelled by the policy;
- the request is for protected paths or outside the project, which a grant cannot clear;
- one of your own `ask` rules in settings matches, because Claude Code still prompts after a hook allow;
- Claude Code's built-in protections apply, such as protected paths and some MCP tools that require interaction.

## Sleep mode

While you sleep, the manager keeps working without waiting on you. It decides what it can, queues what only you may do (push, publish, deploy, recursive delete; a row whose Push is Allow is not queued for push), and writes a private report you read in the morning.

```bash
claude-manager sleep on --until 07:00 --yes   # one project (default: the current git root); --max-continues N sets extra turns (default 10)
claude-manager sleep on --all --yes           # also cover your own Claude Code sessions on this machine
claude-manager sleep status                   # state, counts and sessions
claude-manager sleep report [--last]          # the night report
claude-manager sleep off                      # wake up and restore settings.json
```

Requirements: the policy on, escalate on, a user-scope policy and Claude Code 2.1.319 or later. Any preset works, including Autonomous; sleep never changes the preset. When one of the other requirements is missing, the Policy page offers **Fix and start sleep mode**, and the CLI equivalent is `claude-manager sleep on --fix`. Either one turns the policy and escalation on and moves the policy from project to user scope (your rows and cells are kept) for the night, lists each change first, and wake undoes exactly those changes. `until` must be 10 minutes to 24 hours ahead. The dashboard has the same switch on the Policy page and ends sleep at the wake time; without a dashboard, run `sleep off`.

By default sleep covers only the managers the host starts (dashboard **Apply to: Manager sessions only**). Nothing is written to `~/.claude/settings.json`: the host passes `permissions.denyInsteadOfPrompting` and the sleep hooks to each manager it starts, through `--settings`. A manager that is already running gets them the next time it starts; until then the policy hook and the host's approval relay already deny its prompts at once. Your own terminal sessions keep asking you. With `--all` (**All Claude sessions on this machine**), `permissions.denyInsteadOfPrompting` and the sleep hooks go into `~/.claude/settings.json`, so every Claude Code session on the machine gets a denial instead of a permission prompt, and a project-scope policy moves to user scope until wake. Wake restores the settings file byte for byte either way. A Stop hook keeps the manager working for up to N extra turns per session (never past a budget pause), and its messages are stored in `~/.claude-manager/sleep/` (last 5 nights, never in the database or audit log).

Limits. The manager only delegates, so how much work is done overnight depends on what the workers' permissions allow. Prompts that can still hang a session: workspace trust for a folder not trusted before, MCP re-authentication, usage-limit waits, and the machine going to sleep.

Sleep never loosens a main-session rule you set yourself. Your deny and ask overrides on main stay, and running tests is not loosened either. The manager may edit and commit in the project. An edited build script, test or git hook could still run commands indirectly, so review the night's commits when you wake. A worker started as its own `claude` process inside the project counts as a main session. Only the 5 most recent sleeps' reports are kept.
