# Market

An agent market is a signed catalogue of agents. You add its address, browse it, and hire agents into your team. The market never runs anything. v1 offers free worker agents only.

## Dashboard

The **Market** page lets you add and remove markets, search and open agents, hire, update and fire them, and see which hired agents are revoked or have an update.

- **First run:** with no market added, the page explains what a market is and offers **Add a market**. If an agent-market answers at `http://localhost:3000`, it also offers **Connect to local market**, which still shows the key fingerprint before you trust it.
- **Browse:** search, category chips, sort (Popular, Recently updated, Top rated) and a card grid with **Hire** on each card.
- **Agent page:** tabs Overview, Permissions (each tool and its risk), Versions and Reviews, plus a trust panel with the pinned key and the file's sha256.
- **Hire:** the preview lists the tools, what is not copied, and the divisions you can add the agent to.
- **Installed:** status of each hired agent (Up to date, Update available, Edited, Revoked, Disabled), when its market was last checked, an actions menu and **Check for updates**.

## CLI

```bash
claude-manager market add https://agents.example.com   # shows the key fingerprint; you confirm once
claude-manager market list                              # --refresh checks updates and revocations now
claude-manager market search reviewer                   # --market <name>, --limit 20
claude-manager market show acme/code-reviewer
claude-manager market hire acme/code-reviewer           # or acme/code-reviewer@1.2.0, --as <name>
claude-manager market update my-reviewer                # edited copy: --keep or --take
claude-manager market fire my-reviewer --yes            # --force removes an edited copy
claude-manager market remove agents.example.com         # hired agents stay
```

Every command takes `--json` and `--yes` where it asks first.

## What is checked

Every download is checked for size, sha256 and Ed25519 signature, against a signed index and a revocation list. The market's key is pinned when you add it.

- A hire shows a preview with tools and risky tools. `hooks`, `mcpServers`, `permissionMode` and `initialPrompt` are not copied.
- A revoked agent is disabled and you are told why.
- An update that adds tools needs `--accept-new-tools`.
- An edited copy is never overwritten silently. Choose `--keep` (keep yours) or `--take` (use the market's; yours is backed up).
- If the market is unreachable you see cached results, marked as such.

Agents run with your tools. Review the preview before you hire.

## Publish your own agents and divisions

You can upload an agent or a division you made here, instead of rebuilding it on the market. Only your own custom agents go up; preset, built-in and hired agents are listed as not included, and a division's custom manager is not carried.

1. Create a token with the `publish` scope on the market (its Settings > Tokens), then save it: **Settings > Market** in the dashboard, or `claude-manager market token set` (it reads the token from stdin or a hidden prompt, never the command line). It is kept in `~/.claude-manager/market-credentials.json` (0600) and never shown again: pages show only whether it is set, its last four characters and your handle, and privacy mode hides those too.
2. Publish from the agent page (**Publish to market**) or the division page (**Publish division**), or the CLI:

```bash
claude-manager market publish coder --dry-run              # exactly what is uploaded, the market's lint and the scrub
claude-manager market publish coder                         # asks first; --yes off a terminal
claude-manager market publish --division backend --dry-run
claude-manager market token clear
```

- **The dry run comes first.** It shows the exact agent.md, the listing, the market's lint and the scrub. Publishing confirms what the dry run showed; if the agent changed in between, nothing is uploaded and you review it again.
- **The scrub refuses** secrets, absolute home paths (including `C:\Users\…`) and email addresses, and warns on your user or host name.
- **Versions:** the first publish is 1.0.0; a change of tools or tier is a minor bump, anything else a patch; `--bump major` asks for a major. An unchanged agent has nothing to publish.
- **Already on the market:** if you have an agent of that name there (made by hand), you are offered **Link to existing** (`--link`), which publishes onto it.
- **Divisions:** every member is checked before anything goes up. Members go up one by one, then the pack. If the market queues a member for review, the run stops with "Waiting for review"; run it again once it is approved. If the market asks you to slow down, you are told how long to wait; a rerun resumes. Nothing is rolled back.
- Only you can publish or set the token: an agent session is refused, the dashboard accepts it only from this computer, and with protection on the hook asks before `market publish` or `market token` runs.

Run `claude-manager guide market` for the full options.
