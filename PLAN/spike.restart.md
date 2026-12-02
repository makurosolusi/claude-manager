# Spike: switching the agent of an interactive session (claude 2.1.334, haiku, normal login)

Setup: scratch project with project agents spike-alpha-manager (Agent(spike-alpha1), Read), spike-beta-manager (Agent(spike-gamma), Read), spike-alpha1, spike-gamma. Only the project's `.claude/settings.local.json` `{"agent": "..."}` was changed. Driven in tmux from the project dir. Probe: "Which agents can you delegate to? And what is the code word?" after telling it PELICAN.

## A: `claude --agent spike-alpha-manager --model haiku`, write setting spike-beta-manager, `/restart`
- `/restart` exists ("Session resumed"); conversation kept (PELICAN remembered).
- Header/footer stay `spike-alpha-manager`, delegates = spike-alpha1 only.
- VERDICT: the CLI `--agent` flag WINS over the setting after /restart. Cannot switch this way.

## A2: `claude --model haiku` (no --agent), setting = spike-alpha-manager, change setting to spike-beta-manager, `/restart`
- Footer became `spike-beta-manager`; delegates = spike-gamma only ("spike-alpha1 no longer available"); PELICAN remembered.
- VERDICT: WORKS. Session must be started without `--agent`; the setting is re-read on /restart and the conversation is kept.

## B: setting = spike-alpha-manager (session last ran as beta), `/exit`, `claude --continue --model haiku` (no --agent)
- Resumed as spike-alpha-manager (delegates spike-alpha1 only), PELICAN remembered. The setting wins over the agent the session last used.
- VERDICT: WORKS (tested with --continue; --resume <id> was not run separately, since reading session ids would need ~/.claude).

## C: in-session `/resume`
- Setting changed to spike-beta-manager, then `/resume` and picked the same session: stayed spike-alpha-manager (the picker labels sessions `@spike-alpha-manager`).
- VERDICT: does NOT switch; /resume keeps the session's stored agent. /config and /agents not tried.

## Conclusion for the host
Start the interactive session WITHOUT `--agent` and drive the agent through `agent` in `.claude/settings.local.json`; to switch, write the setting and send `/restart` (or /exit + `--continue`/`--resume`). Starting with `--agent` pins the agent.
Caveat: one run each, haiku, bypass-permissions mode seen in the footer.
