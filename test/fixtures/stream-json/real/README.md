# Real Claude Code captures

Raw wire lines from one logged-in `claude` 2.1.335 run (Step 0 of the Workspace plan), in a throwaway temp project,
with the host's own argv (`chatArgv` + `--model haiku --max-budget-usd 0.3`), cost about $0.015 in total.
Each line has `"dir":"in"` (host to claude stdin) or `"dir":"out"` (claude stdout). Sanitized: the temp project is
`/PROJ`, the home is `/HOME`; hook, plugin, agent and rate-limit lines are dropped, and long lists are trimmed.

- `approval-setmode.jsonl`: image user line (and its echo), `init` (slash_commands, skills, permissionMode), a Write `can_use_tool` with
  `permission_suggestions` (setMode), the allow with `updatedPermissions`, and the `set_permission_mode` request + ack.
- `approval-bash-rules.jsonl`: a Bash `can_use_tool` whose suggestions are `addRules` + `addDirectories`.
- `clear.jsonl`: `/clear` sends `conversation_reset`, then a new `init` with a new `session_id`.
