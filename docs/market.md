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

Run `claude-manager guide market` for the full options.
