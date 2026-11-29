# Usage analytics and privacy

- `sync` reads `~/.claude/projects/**/*.jsonl` (or `$CLAUDE_CONFIG_DIR/projects`) incrementally, reading only new bytes, into `~/.claude-manager/data.db`.
- `sync`, `stats` and `dashboard` make no network requests for analytics. These contact the network:
  - `install.sh`, `update` and `update --check` contact GitHub.
  - The Claude page runs `claude plugin` install, update and marketplace update through the `claude` CLI.
  - The host makes haiku calls (through `claude`) for the project brain, when it is enabled.
- Prompt text is stored locally by default. Set `storePromptText` to `false` to keep metadata only.
- The dashboard binds to loopback (`127.0.0.1`) by default. `--host` or `dashboardHost` opens it to a LAN, and then devices must pair. Its `/api` routes reject any request whose Host header is not `127.0.0.1:<port>` or `localhost:<port>`, or listed in `allowedHosts`. Its writes are agent, tier and policy changes, hiding projects, and archiving or deleting sessions (`--read-only` turns them all off). They need a per-process token, and they go to `config.json`, `data.db` (session archive and delete only) and your Claude Code agent files and `settings.json`. The Claude page can also write Claude Code settings files and CLAUDE.md, and run `claude plugin`.
- Deleting a session (`sessions forget`, or Delete permanently in the dashboard) only removes it from `~/.claude-manager/data.db` and keeps sync from importing it again. Claude Code transcripts are never touched, and the policy audit log is kept.
- The permission policy audit (`~/.claude-manager/policy-audit.jsonl`, then `data.db`) stores the time, session and agent ids, role, tool name, capability, decision and rule. It does not store tool inputs, paths or commands. Rows are kept 30 days or up to 200,000 rows, and the file rotates at 5 MiB.
- Worker heartbeats (`~/.claude-manager/heartbeat/`) store, locally, the timestamp, tool name, agent type and a cwd of at most 200 characters. They hold no prompts, commands or tool inputs, and they are never sent anywhere. Old session directories are swept after 24 hours.
- Costs are estimates at public API list prices, priced by the model that served each request. They are not your bill, and subscription plans are not billed this way.
- Prices come from built-in defaults, then Claude Code's local price cache, then `~/.claude-manager/pricing.json`. The last source wins for each model ID. Costs are recomputed when prices change.
- Background calls that Claude Code does not write to transcripts (for example, title generation) are not counted.
- Remaining context is an estimate. Transcripts do not record the context window, so it is inferred from the model ID.
