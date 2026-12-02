# Market

An agent market is a signed catalogue of agents. You add its address, browse it, and hire agents into your team. The market never runs anything. v1 offers free worker agents only.

## Dashboard

The **Market** page lets you add and remove markets, search and open agents, hire, update and fire them, and see which hired agents are revoked or have an update.

## CLI

```bash
claude-manager market add https://agents.example.com   # shows the key fingerprint; you confirm once
claude-manager market list                              # --refresh checks updates and revocations now
claude-manager market search reviewer                   # --market <name>, --limit 20
claude-manager market show acme/code-reviewer
claude-manager market hire acme/code-reviewer           # or acme/code-reviewer@1.2.0, --as <name>
claude-manager market update my-reviewer                # edited copy: --keep or --take
claude-manager market fire my-reviewer                  # --force removes an edited copy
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
