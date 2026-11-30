# Roadmap

Nothing here is scheduled. Items under "Post-1.0" are ideas that were triaged and deferred. Items under "Won't do" are decided.

## v2.1

Done:
- Stalled-worker detection (heartbeats, `workers status`, `mcp__cm__status`, dashboard badges)
- Goal, tasks, decisions and running workers restored after a compaction
- Manager self-work meter
- Manager decisions in the sleep report
- Decisions project filter and Saved · Undo for "What managers may grant"
- UX sweep across pages
- `hook subagent-beat` and `hook subagent-stop`

Open:
- Wake an idle interactive manager when Claude Code supports it (`asyncRewake` did not wake an idle main session on 2.1.332)

## Post-1.0

**Claude page**
- MCP add/remove (secrets in argv)
- MCP health (spawns stdio servers)
- Marketplace add/remove
- Output styles
- MDM and server-managed views
- `--settings` visibility
- File watching
- `CLAUDE_CONFIG_DIR` profiles
- Listing plugin and frontmatter hooks

**Machine**
- Per-project `claude purge`
- Temp-dir and scratchpad cleanup
- node and bun cache sizes
- A Worker-based scanner
- Windows
- Moving the orphan tick onto `process.kill`

**Shell checks**
- `claude --model x purge`
- Kills through script files
- curl proxies (also `.curlrc` and DNS names that resolve to loopback)
- `find -delete`, aliasing and a host held in a variable

**Host**
- Re-arm resume timers at boot
- A global weekly fallback
- Auto-kill a wedged host
- Persist device lockouts
- Custom manager-role exemption

**Product**
- Per-role tier recommendations
- Statusline collector
- `prune --older-than` and CSV/JSON export
- Homebrew tap and npm package
- `dashboard --open`

**Docs**
- Refresh the README screenshots for the Managers, Policy, Claude and Machine pages

## Won't do

- Writing `~/.claude.json`
- User and local MCP toggles
- Permissions on the Claude page (the Policy page owns them)
- `userConfig`
- Revealing masked values
- Budgets across machines
- A trash-retention config key
