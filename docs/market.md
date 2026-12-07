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
claude-manager market update my-reviewer@1.1.0 --allow-downgrade   # go back to an older version
claude-manager market fire my-reviewer --yes            # --force removes an edited copy
claude-manager market remove agents.example.com         # hired agents stay
```

An update never moves you to an older version by itself. If the newest version was withdrawn, `market update` says so and keeps yours; to go back on purpose, pin the version with `--allow-downgrade` (the dashboard asks with an "Install the older version" tick).

Every command takes `--json` and `--yes` where it asks first.

## What is checked

Every download is checked for size, sha256 and Ed25519 signature, against a signed index and a revocation list. The market's key is pinned when you add it.

- A hire shows a preview with tools and risky tools. `hooks`, `mcpServers`, `permissionMode` and `initialPrompt` are not copied.
- A revoked agent is disabled and you are told why.
- An update that adds tools needs `--accept-new-tools`.
- An edited copy is never overwritten silently. Choose `--keep` (keep yours) or `--take` (use the market's; yours is backed up).
- If the market is unreachable you see cached results, marked as such.

Agents run with your tools. Review the preview before you hire.

## Skills bundled with an agent

An agent can ship with its own skill folder (`SKILL.md` plus scripts). It is code that runs on your machine, so a hire lists every file and needs your consent: tick the box in the dashboard, or pass `--accept-code`. An agent session can't give this consent.

```bash
claude-manager market hire acme/code-reviewer --accept-code --yes
claude-manager market update my-reviewer --accept-code --yes   # when an update changes the skill files
```

- The skill installs to `~/.claude/skills/<name>/`. An update that changes its files asks again.
- If you edited the skill folder, an update asks `--keep` or `--take`. `--take` first copies your folder to `~/.claude-manager/backups/skills/`, and your agent.md to `~/.claude-manager/backups/agents/`.
- To publish a skill with an agent, list the agent's own name under `skills` in its front matter. `market publish <name> --dry-run` then lists every skill file. A symlink, a binary file or a secret refuses the publish.

## Agent files

An agent file (`<name>.agent`) is one file that carries an agent and its skill folder. Send it by USB, AirDrop, email or chat; the receiver installs it. Nothing runs at install: `hooks`, `mcpServers`, `permissionMode` and `initialPrompt` are not copied, and Protection still gates every Bash call.

These files are for claude-manager. They are not GitHub Copilot's `.agent.md` files. The content decides, not the name, so a renamed or `.agent.txt` copy still installs.

Export:

```bash
claude-manager export coder                    # writes ./coder.agent
claude-manager export coder --out ~/Desktop/coder.agent --force
```

In the dashboard, open the actions menu of an agent on the **Agents** page and choose **Export agent file**. Export refuses an agent that holds a secret or a personal path, and names the file and line. A market agent exports as the market signed it, without your edits.

Skills: the file bundles one skill, the one with the same name as the agent. Any other skill the agent preloads is not bundled; export succeeds and lists it ("Not included: helper-skill"). The receiver needs those skills installed in `~/.claude/skills`, and the install preview warns ("Needs skills you don't have: helper-skill") when they are missing.

Install:

```bash
claude-manager hire ./coder.agent              # shows a preview, then asks
claude-manager hire ./coder.agent --as coder-copy --accept-code --yes
```

- **Dashboard:** drop the file on any page, or click **Install agent file…** on the Agents page. A drop on an upload zone goes to that zone.
- **macOS app:** double-click the file, or choose **Open with > claude-manager**. See [native.md](native.md#agent-files).
- **Windows and Linux:** the CLI or a dashboard drop. There is no file association.
- The limit is 4 MiB. Over that, or not an agent file, the install is refused.

Every install shows a preview first: tools (risky ones marked), what is not copied and the skill files.

- **Signed:** exported from a market agent. If you added that market, it installs as a normal market hire, so market updates and revocations apply. Without that market it installs as unverified.
- **Unverified:** any other file, such as your own agent. Nobody reviewed it. If it carries code, you must accept it yourself (`--accept-code`, or the box in the dashboard).

Versions of an agent you already installed from a file:

| The file is | What happens |
|---|---|
| Newer | Asks first, like a market update. An edited copy needs `--keep` or `--take` (`--take` backs yours up). Added tools need `--accept-new-tools`. |
| The same content | Nothing changes. |
| Older | Refused unless you pass `--allow-downgrade` (or tick **Install the older version**). |
| Same version, other content | Refused. Ask for a new export, or install it with `--as`. |

If another agent already has the name (your own, a plugin's, or a different origin), the file installs as `<name>-2`, or under the `--as` name. A file never replaces it, and an unverified file never replaces a market agent.

Updates: a signed file updates from its market. An unverified file has no update channel; open a newer file to update it.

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
