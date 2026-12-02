# Spike: resume a session under a different main agent

Date 2026-12-02, claude 2.1.334, model haiku. Isolated HOME + CLAUDE_CONFIG_DIR in a scratch dir (auth via env ANTHROPIC_AUTH_TOKEN, value never printed). Project agents: alpha-manager (tools `Agent(alpha1), Read`), beta-manager (`Agent(gamma), Read`), subagents alpha1, gamma.

## Commands (redacted output)
1. `claude -p --model haiku --agent alpha-manager --output-format json "remember the word PELICAN. reply OK"`
   -> session_id d1376af0-..., result "OK"
2. `claude -p --model haiku --resume <id> --agent beta-manager --output-format json "<what word / which agents can you delegate to>"`
   -> same session_id, is_error false: "PELICAN. Delegable agent types: gamma (Read tool only); alpha1 is no longer available."
3. same + `--fork-session`
   -> NEW session_id 83eef942-..., "PELICAN. Delegable agent type: gamma (Read tool only)."
4. control: resume with `--agent alpha-manager`
   -> "PELICAN. ... alpha1 ...; gamma is no longer available."

## Verdicts
- (a) Resume under a different --agent succeeds: PASS
- (b) Conversation kept (PELICAN): PASS
- (c) New agent's `Agent(gamma)` allowlist applied, old roster gone: PASS (model also is told alpha1 is no longer available, i.e. roster delta is injected)
- --fork-session + --resume + --agent: PASS (new id, history kept, beta roster)

## Caveats
- Plain resume keeps the same session id and appends to the same transcript, so the agent switches in place; use --fork-session to preserve the original.
- Verified via the model's self-report of its Agent tool roster, not by forcing a disallowed spawn. Also only tested one turn each; the beta system prompt applying was not separately checked.
