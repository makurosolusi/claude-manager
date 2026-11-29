# Roadmap

Nothing here is scheduled. Items under "Post-1.0" are ideas that were triaged and deferred. Items under "Won't do" are decided.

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

**Shell floor**
- `claude --model x purge`
- Kills through script files
- curl proxies (also `.curlrc` and DNS names that resolve to loopback)

**Host**
- Re-arm resume timers at boot
- Persist triage shadow stats
- Count triage spend in the budget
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
- Automatic triage promotion
- Budgets across machines
- Changing owner floors
- A trash-retention config key
