# Protection

By default claude-manager never denies, asks or prompts, for any agent, in any permission mode. Your Claude Code mode decides. It only records three things so you can see them later: push/release, recursive folder delete, and reading or writing a secret file (`claude-manager policy audit`). The record holds the agent, the session and the time; never the command or a path.

If you want to be asked first, turn it on:

```bash
claude-manager protect            # show the mode
claude-manager protect ask        # the three ask you first
claude-manager protect manager    # a worker is sent to its manager, your own session asks you
claude-manager protect off        # the default
```

| Mode | The three | Everything else |
|---|---|---|
| `off` | recorded | untouched |
| `ask` | ask you: every agent, session, mode (bypass included) and project | untouched |
| `manager` | a worker is denied with the one `claude-manager grant` command its manager runs to allow it; a main session asks you | untouched |

With protection on, an agent changing the protection itself asks you too: `protect <mode>`, `policy set`, `uninstall`, a worker's `grant`, the state files under `~/.claude-manager` that hold the mode, cells, grants and orders, and the dashboard's policy API. Every other claude-manager command is free. If plan mode or Claude Code's own prompts appear, that is your Claude Code mode, not claude-manager.

It is a seat belt, not a sandbox: it reads what a command says in one pass and prefers missing an exotic spelling over a false alarm.

## What counts

- **Push/release:** `git push`, `gh release create|edit|upload|delete`, `gh pr merge`, `npm|bun|pnpm|yarn|cargo publish`, `docker push`, `fly deploy`, `vercel` deploys. A dry run doesn't count.
- **Recursive delete:** `rm` with `-r`, `-R` or `--recursive`.
- **Secret files:** `.env` files (not `.env.example`, `.sample`, `.template`, `.dist`), private keys, credential files. Read, Edit and Write count, and so do a command's file operands (`cat .env`, `echo A=1 >> .env`).

Text is never an action: heredocs, `echo`, `grep` patterns, commit messages and file names that only look sensitive. Not seen: variables, aliases, functions, scripts on disk, and deletes other than `rm`.

## Cells

A cell is your own choice for one agent and capability. It is honoured in every mode, `off` included, and nothing but you sets one.

```bash
claude-manager policy set coder web deny
claude-manager policy set reviewer push allow
claude-manager policy set coder push default    # leave it to Claude Code, also while protection is on
claude-manager policy show                      # the mode and only the cells you set
```

Agents are `main` (your session), your roles, and `unknown` (every other agent). Capabilities: `read`, `edit`, `test`, `shell`, `web`, `agents`, `git`, `push`, `mcp`, `secrets`, `control`, `delete`. When one call touches several, the strictest cell wins.

## Grants, orders and the 24 h Allow

These only matter in `ask` and `manager`; in `off` nothing is installed for them.

- **Grant.** A manager runs `claude-manager grant <agent> <cap> --reason "..." --risk low|medium|high --reversible yes|no` (`grant_worker` in a host manager). It covers that session's workers for a limited time. The delegation says which capabilities it may grant: everything except `control` by default. One left out asks you.
- **Order.** When you type an explicit command such as "push to origin", push is lifted for that session and the workers it sends, until the session ends or you revoke it.
- **Allow for 24 hours** on a policy request lifts one cell for a day.

None of them lifts a `deny` cell. Managers record what they decide: `claude-manager decisions list`.

## Sleep mode

```bash
claude-manager sleep on --until 07:00 --yes   # managers the host starts; --all covers every session
claude-manager sleep report
claude-manager sleep off
```

Managers keep working while you sleep and leave a report. With protection on, what would ask you is denied and queued in that report; `--all` then also writes `permissions.denyInsteadOfPrompting`, and waking restores your settings byte for byte. With protection off nothing is denied or queued. `install` and `update` refuse while asleep, because they restart the host.

## What is written

`install` adds one PreToolUse hook and the session hooks to `settings.json`, never a permission rule. `protect ask` and `protect manager` add one more hook (owner orders), and `protect off` removes it again, byte for byte. `uninstall` restores the file you had. A hook that fails says nothing and Claude Code goes on; with protection on it also leaves one stderr line.

Hooks inherit the variables a project sets in `.claude/settings.json`, so the installed hook takes its state directory from where its own binary lives, and on macOS and Linux runs as `/usr/bin/env -u BUN_BE_BUN -u BUN_OPTIONS <binary> hook …`. Windows has no `env`, so those two still apply there.

## Coming from 2.x

`install` or `update` moves you to `off` and says so in one line. Cells you set by hand are kept; presets, their cells, the flags and the paths set with `set-paths` are gone (your old `config.json` is in `~/.claude-manager/backups`). A sleep in progress is ended. `policy apply <preset>` only says that presets are gone.
