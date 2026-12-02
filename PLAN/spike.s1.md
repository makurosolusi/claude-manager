# Spike S1: Agent() allowlist and frontmatter keys (2026-12-02)

Env: claude 2.1.334, haiku, `-p`, isolated `HOME` and `CLAUDE_CONFIG_DIR` under the session scratchpad (nothing copied from the real config; auth came from environment already present, values not printed). Agents `alpha`, `beta`, `gamma` (tools: Read) and `mgr` (`tools: Agent(alpha, beta), Read`) in `$CFG/agents/`.

## Q1: does `Agent(alpha, beta)` restrict spawning?
| Command (abridged) | Result |
|---|---|
| `claude -p "Use Agent, subagent_type gamma..." --agent mgr --model haiku --max-turns 4 --dangerously-skip-permissions` | Refused: `Agent type 'gamma' not found. Available agents: alpha, beta` |
| same with `alpha` | Spawned, returned `alpha-done` |
| `claude -p "List every subagent_type your Agent tool description lists" --agent mgr ...` | `alpha, beta` |

Verdict: **PASS.** The allowlist is enforced, and `gamma` is hidden from the Agent tool description, so the restriction also saves tokens. The refusal reads as "not found", not "not allowed". A roster name whose file is missing probably gives the same text (not tested separately). Prompt-only "advisory roster" fallback is NOT needed.

## Q2: frontmatter keys, user agent vs plugin agent
Probe agent had `name, description, tools: Read, model: haiku, color, effort, foo: bar (unknown), permissionMode: plan, mcpServers, hooks (PreToolUse Read -> touch flag file)`. One copy in `$CFG/agents/usr.md`, one in a `--plugin-dir` plugin (`pl:plg`).

| Key | User agent (`~/.claude/agents`) | Plugin agent | Basis |
|---|---|---|---|
| name, description, tools, model | honoured | honoured (name namespaced `pl:plg`) | observed: both spawned, read the file, answered `hello` |
| color, effort | accepted, no error | accepted, no error | observed no error; effect not verified |
| unknown key (`foo`) | ignored, no error | ignored, no error | observed |
| hooks | **honoured**: `hook-usr.flag` created | **ignored**: `hook-plg.flag` absent | observed |
| mcpServers | not verified | not verified | docs recall: user honoured, plugin ignored |
| permissionMode | not verified (run used bypass flag) | not verified | docs recall: user honoured, plugin ignored |

Verdict: only `hooks` is observed to differ. The `mcpServers` and `permissionMode` lines are from documentation memory and were not checked. Re-verify them before T1 relies on them. They still fit the plan's "list as dropped on hire" rule: a hired plugin agent that keeps them would gain powers the plugin never had. Hiring should still strip them by default, as the plan says.

## Notes
- `-p` prints a stdin warning unless `</dev/null`.
- Cost: about 8 haiku runs.
