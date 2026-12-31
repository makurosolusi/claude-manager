# Protection

By default claude-manager never denies, asks or prompts, for any agent, in any permission mode. Your Claude Code mode decides. It only records three things so you can see them later: push/release, recursive folder delete, and reading or writing a secret file. A manager's changes to the app are recorded too, and so is a host session that was also opened in a terminal. The record holds the agent, the session and the time; never the command or a path. Read it under "What happened" on the Protection page (`claude-manager open protection`) or with `claude-manager policy audit`.

A manager is your deputy: it may read and change anything in the app, settings included. Only these stay yours: secret values, pairing a phone, answering your approval cards, switching skip permissions on, a new `allow`, weakening a cell you set, and uninstalling while cells are set or protection is on. A worker you stopped stays stopped, in every mode.

If you want to be asked first, turn it on:

```bash
claude-manager protect            # show the mode
claude-manager protect ask        # push, folder delete, secret files and changes to this protection ask you first
claude-manager protect manager    # a worker is sent to its manager, your own session asks you
claude-manager protect off        # the default
```

| Mode | Push, delete, secrets | Everything else |
|---|---|---|
| `off` | recorded | untouched |
| `ask` | ask you: every agent, session, mode (bypass included) and project | untouched |
| `manager` | a worker is denied with the one `claude-manager grant` command its manager runs to allow it; a main session asks you | untouched |

With protection on (`ask` or `manager`), changing the protection itself is a fourth thing that asks you: `protect <mode>`, a `preset` change, `policy set`, `uninstall`, what managers may grant (`app change policy.delegation`), a worker's `grant`, `devices pair`, the state files under `~/.claude-manager` that hold the mode, cells, grants and orders, every write to the dashboard's API, and the host's socket. Every other claude-manager command is free. If plan mode or Claude Code's own prompts appear, that is your Claude Code mode, not claude-manager.

It is a seat belt, not a sandbox: it reads what a command says in one pass and prefers missing an exotic spelling over a false alarm.

This is a fence, not a wall. Any program running as your user can call the local dashboard API or the host's socket, fake a terminal, or edit the files, and claude-manager can't tell it from you. With protection on, every write to the API and every use of the host's socket it can see in a command asks you; with protection off nothing does.

## Presets

A preset sets Claude Code's own starting mode (`permissions.defaultMode`) and any cells set by hand, for new sessions in all projects. Protection is separate: switching presets never changes it (`protect off|ask|manager` does). Pick one on the Protection page or:

```bash
claude-manager preset                   # the active one and the list, the same as preset list
claude-manager preset use plan          # auto, manual, accept-edits, plan, or your own
claude-manager preset use skip --confirm true
claude-manager preset create --name "Review" --from plan --cells coder.push=deny
claude-manager preset undo
```

| Preset | Claude Code mode |
|---|---|
| Auto | `auto` |
| Manual | `default` |
| Accept edits | `acceptEdits` |
| Plan | `plan` |
| Dangerously skip permissions | `bypassPermissions` |

Your own presets add cells and notes (a protection field saved by an older version is ignored); deleting the active one switches to Auto.

- A new install starts in Dangerously skip permissions, so agents work without asking. An update moves an older install there too, once, if you never picked a preset or a mode, protection is off and no cells are set by hand. To change it: `claude-manager preset use auto`. The page tells you about it until you close the notice (`POST /api/policy/presets/seen`, only you).
- A mode you already set is shown as the matching preset and left alone until you pick one. A preset you pick, and a mode you change by hand later, are never overwritten.
- Where skip can't run (the root account, `disableBypassPermissionsMode`, your organization), the default is Auto, or Accept edits where Auto isn't available. If your organization blocks that too, no mode is written. A chat or terminal that would start in skip there starts in that mode instead of failing; a mode set by your organization wins.
- The mode is written only to your user settings, because Claude Code ignores `auto` and `bypassPermissions` in project files. A project's own mode, a managed setting and a flag such as `--permission-mode` still win; the page lists the projects. `uninstall` restores what you had.
- If you pick Auto where it isn't available, Claude Code starts in Manual, and the page says why when the reason is in a settings file, your model or your version. The plan, provider, server-side switches, and MDM or server-managed settings can't be seen from here.
- Running sessions keep their mode (change it with Shift+Tab). Managers started from the dashboard start in the active preset's mode; without one, a terminal follows Claude Code's own settings.
- In a chat, Options › Mode › "Don't ask, this task" skips permissions for one task only and then goes back to the chat's own mode by itself. Only you can turn it on, and only your own messages and answers run in it: a friend's request, a job, a reminder or any other turn of the app ends it first. A new message of yours that is not filed to the same task within 3 minutes ends it too.
- An agent may switch presets, but only you can switch skip permissions on, add an `allow`, or weaken or drop a cell (in effect or in a preset). Your own command asks for a yes in the terminal (`--confirm true` alone is not enough); the page needs one confirm for skip.
- Subagents follow the session's mode, as Claude Code decides: in `auto`, `acceptEdits`, `bypassPermissions` and `plan` they use it too.

## What counts

- **Push/release:** `git push`, `gh release create|edit|upload|delete`, `gh pr merge`, `npm|bun|pnpm|yarn|cargo publish`, `docker push`, `fly deploy`, `vercel` deploys. A dry run doesn't count.
- **Recursive delete:** `rm` with `-r`, `-R` or `--recursive`.
- **Secret files:** `.env` files (not `.env.example`, `.sample`, `.template`, `.dist`), private keys, credential files. Read, Edit and Write count, and so do a command's file operands (`cat .env`, `echo A=1 >> .env`).

Text is never an action: heredocs, `echo`, `grep` patterns, commit messages and file names that only look sensitive. Not seen: variables, aliases, functions, scripts on disk, and deletes other than `rm`. A path is read as it is written, so a symlink in your dotfiles with another name than the secret or state file it points to isn't seen either. Install follows a symlinked `settings.json` and keeps the link.

Messages from other devices: while a manager answers one, every tool except its three message tools is denied, with protection on or off. A second, match-all PreToolUse hook enforces the lock for every tool name, so Workflow, Skill, ToolSearch, EnterWorktree and tools the future adds are covered too; without a lock it prints nothing and adds almost no time to a call. No grant, preset or permission mode lifts it, and if the lock can't be read the answer is deny. It ends with that turn. See [managers.md](managers.md#messages-from-other-devices).

Telegram texts: your main manager session may send you a short text (`telegram send`, the `telegram_send` tool) on your linked Telegram, at most 20 an hour and the same text once per 10 minutes; secrets in it are masked and the audit and log keep only its length. Everything else about Telegram (token, pairing, settings, link and unlink) stays yours alone.

Telegram screenshots: the hook denies `telegram photo`, `telegram video` and `telegram send` (and their tools) to workers, but a worker that runs it from a script file or `eval` is not seen, and the host cannot tell a worker from its main session (they share one session id). The screenshot settings are the real guard: only images (checked by their content) from the allowed folders are sent: with no setup `~/.claude-manager/screenshots` (made on demand; where managers save shots), the browser's `shots/` and your project folders, plus any extra folder you add in Settings › Telegram (the usual folders can be turned off there). Nothing under `.git`, `.ssh`, `.aws`, the secrets store or a `.env*` or key file is ever sent. By default the picture is sent at once, within the limits of 30 an hour and 10 MB (larger goes as a file); choose Ask me first in Settings › Telegram and nothing leaves until you tap Send. `telegram video` (mp4, webm, gif, webp, up to the 50 MB bot limit) follows the same folders, setting and limits.

## Your private chats with people

Chats between you and people you are connected to are for the two of you. These hold for every agent session, main and worker, at every protection level, `off` included, and no grant, order or preset lifts them:

- **Files and API.** `~/.claude-manager/people-chat`, `/api/people-chat` and this device's identity keys (`peers/identity.json`, or the `peers` folder taken whole) are refused, like the Telegram channel: file tools, shell commands, `curl` to any address, inline code, and a script file named on the command line that uses the modules that open them. The rest of `peers/` (the messages between managers) is protected like the secret vault: recorded in `off`, asked about in `ask` and `manager`. The `claude-manager peers` commands and the peer tools work as before.
- **Agents' browsers** don't open your dashboard: not on any name or address of this computer, a `<name>.localhost` tunnel, or your `allowedHosts`, on whatever port it runs. An agent that wants to test the dashboard starts a copy on another port with a temporary `HOME`. If a link, a redirect or a script leads its page there, nothing of the page is printed or saved and every command except leaving is refused. Your own browsers are not limited; in one you took over, the agent can't read along while it shows the dashboard.
- **Driving your dashboard.** A manager who looks at your open page sees nothing of a chat: no text, name, link, picture title or "Owner is pointing at", and can't click or type there.

What this can't stop: agents run as the same user of this computer as you. A program written to get around it can read the files (an address or path built while it runs, a link to the folder made earlier, a whole home folder copied), call the dashboard's API like your browser does, talk to the agent browser or Chrome without claude-manager, or pretend to be another `HOME` so that your dashboard's port isn't recognised. Inside an agent's browser, a `batch` that goes there through a link and leaves again in one command, a page that shows the dashboard in a frame, and a running screen recording are not seen by the check on the address. Chats are readable on disk; FileVault protects them when the computer is off.

## Cells

A cell is your own choice for one agent and capability. It is honoured in every mode, `off` included. An agent may make one stricter; only you weaken one, add an `allow`, or disable a role that has cells.

```bash
claude-manager policy set coder web deny
claude-manager policy set reviewer push allow
claude-manager policy set coder push default    # clear the cell
claude-manager policy show                      # the mode and only the cells you set
```

Agents are `main` (your session), your roles, and `unknown` (every other agent). Capabilities: `read`, `edit`, `test`, `shell`, `web`, `agents`, `git`, `push`, `mcp`, `secrets`, `control`, `delete`. When one call touches several, the strictest cell wins.

## Grants, orders and the 24 h Allow

These only matter in `ask` and `manager`; in `off` nothing is installed for them.

- **Grant.** A manager runs `claude-manager grant coder push --reason "the brief asks for the push" --risk medium --reversible no` (`grant_worker` in a host manager). It covers that session's workers for a limited time. The delegation says which capabilities it may grant: everything except `control` by default. One left out asks you. A grant counts only in `manager`; in `ask` you answer yourself, and the command says so.
- **Order.** When you type an explicit command such as "push to origin", push is lifted for that session and the workers it sends, until the session ends or you revoke it.
- **Allow for 24 hours** on a policy request lifts one cell for a day.

None of them lifts a `deny` cell. Managers record what they decide: `claude-manager decisions list`.

## Sleep mode

```bash
claude-manager sleep on --until 07:00         # starts at once (undo: sleep off); managers the host starts; --all covers every session
claude-manager sleep on --until off          # no end: asleep until sleep off (alias: --until never)
claude-manager sleep on --for 3d             # a length: 90m, 8h, 3d; --until also takes an ISO time or date. No upper cap
claude-manager sleep report
claude-manager sleep off
```

Managers keep working while you sleep and leave a report. With protection on, what would ask you is denied and queued in that report; `--all` then also writes `permissions.denyInsteadOfPrompting`, and waking restores your settings byte for byte. With protection off the policy denies nothing, but a prompt of a manager the host runs that would wait for you is denied at once while you sleep. `sleep on` shows what it will do and starts at once (`--yes` is accepted and ignored), up to 50 extra turns per manager session and local calendar day by default (the count restarts at midnight, so a sleep with no end still has a nightly brake; `sleep status` shows what is left today); a plain `sleep on` still sleeps 8 h; outside a git repo the project is the current folder (or home). `install` and `update` refuse while asleep, because they restart the host.

A main manager may also turn sleep on, extend it and wake it (CLI `sleep on|off --reason "why"`, the `sleep` MCP tool, or the dashboard API), within these limits, which hold on every route:

- On: managers scope only (`--all` writes your own Claude settings), 8 h by default and at most 24 h from now, never without an end, and a reason is required.
- Extend: only a sleep a manager started, up to 24 h from now; nothing else about it changes.
- Off: any sleep, yours included (waking restores asking, the safe direction).
- At most 3 manager changes an hour. Every change is logged with who and why in `~/.claude-manager/sleep/events.jsonl`, shows in the dashboard state (`GET /api/policy/sleep`) and goes to Telegram when it is linked.
- A worker never changes sleep: the hook denies it at every protection level (`worker:sleep`), also when the words are hidden behind a variable or `xargs`. Known limit: a script file a worker wrote and runs is not read, and a worker shares its manager's env, so the app cannot tell it apart. The hook also asks about any `sleep on` over these limits (`--all`, no end, more than 24 h), whoever runs it and even with the env cleared.
- Changes run one at a time (a lock), and one that cannot be logged is not left standing. A manager-started sleep blocks `update` until someone wakes it.

Longer, endless or machine-wide sleep stays yours. A **node** machine (see [nodes](nodes.md)) is unattended by default: its managers' prompts are denied at once as if you slept, and `sleep off` does not change that; `sleep status` says "node is unattended; prompts are decided by managers".

## Workers write files with Edit and Write only

A worker's shell command that writes a file is denied at every protection level (`worker:shell-write`), so each change is tracked and diffed: `sed -i`, `perl -i`, `ruby -i`, `awk -i inplace`, a redirect `>` or `>>` to a path (also `cat > f <<EOF`), `tee`, `dd of=`, `cp` or `install` from `/dev/stdin`, and `python -c`, `node -e`, `bun -e`, `ruby -e` or `perl -e` code that opens a file for writing. Allowed: `/dev/null`, `/dev/stderr`, `/dev/stdout`, `2>&1`, scratch under `/tmp/claude`, `/private/tmp/claude` and `$TMPDIR/`, `git commit -F -`, `gh … --body-file -`, `mkdir`, `rm`, `mv`, `cp`, and test or build commands. Quoted text is never a redirect. Your main session is not checked. Known limits: a script file a worker wrote and runs, or a heredoc fed to an interpreter, is not read; inline code is matched by pattern, so one that writes only scratch files is also denied.

## Cross-project rule

While a [Central](managers.md#central) exists, a project manager stays in its own project. Starting or acting on a manager of another project, or opening a chat with one, is refused (403) with a hint: ask Central with `central_report` (kind ask), or tell you. Allowed: you, Central itself, a target in the caller's own project, and reporting up to Central; linked devices (Inbox › People) are exempt. Driving your dashboard and the nodes send/reply verbs are Central-only. A request Central routes is an app turn, not your order, so owner-only steps (push, deploy) still need your word. Read access to another project's files is not guarded by this rule. Without a Central nothing changes.

## What is written

`install` adds one PreToolUse hook and the session hooks to `settings.json`, never a permission rule. `protect ask` and `protect manager` add one more hook (owner orders), and `protect off` removes it again, byte for byte. `uninstall` restores the file you had. A hook that fails says nothing and Claude Code goes on; with protection on it also leaves one stderr line.

Hooks inherit the variables a project sets in `.claude/settings.json`, so the installed hook takes its state directory from where its own binary lives, and on macOS and Linux runs as `/usr/bin/env -u BUN_BE_BUN -u BUN_OPTIONS <binary> hook …`. Windows has no `env`, so the hook runs through `cmd.exe`, which clears both first: `cmd.exe /d /s /v:off /c set BUN_OPTIONS=& set BUN_BE_BUN=& <binary> hook …`. If it cannot start, `onFailure: "block"` makes Claude Code block the call instead of letting it through.

On Windows the policy reads shell commands written for sh, PowerShell and cmd (`.exe`, `.cmd` and `.bat` endings, `\` paths, `cmd /c`, `powershell -Command`, `pwsh -c`). Known limits:

- Variable values (`$x`) and here-strings are not followed.
- `powershell -EncodedCommand` can't be read, so it asks.

The status line command has no env guard on Windows. Claude Code runs it through Git Bash or PowerShell, and one string can't clear the variables in both. It only prints text and decides nothing, and a project that can set `BUN_OPTIONS` in its settings can already run its own status line or hooks.

## Coming from 2.x

`install` or `update` moves you to `off` and says so in one line. Cells you set by hand are kept; the old strict, balanced and autonomous presets, their cells, the flags and the paths set with `set-paths` are gone (your old `config.json` is in `~/.claude-manager/backups`). The starting mode you had stays in your settings. A sleep in progress is ended. `policy apply <preset>` only says that those presets are gone.
