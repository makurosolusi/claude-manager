# Manager answers its own workers' approvals (owner order 2026-12-11)

The owner said "ya" to this: a manager may answer permission prompts raised by its own workers, within limits. It came out of the noc-1 incident, where a worker's psql call in /tmp sat pending for the absent owner.

## Rules
- **Who may answer:** only the main thread of the manager session that owns the worker. Calls from a subagent (the hook payload has `agent_id`) are refused, and so are calls from any other session. A manager never answers its own prompts; those stay with the owner (they block its turn anyway).
- **What:** pending approvals (`managers approvals`) whose `agent_id` is a worker of the caller's session.
- **Setting:** `managerApprovals` = `off` (default) | `low` | `all` | `sleep-only`.
  - `low`: only when the request's risk is low by the existing risk logic, or it touches only temp paths and the project.
  - `sleep-only`: like `all`, but only while sleep mode covers the project.
  - Owner-only to change.
- **Limits:** a Protection Block cell still wins and can't be approved. Policy deny is never turned into allow. Answering "allow" applies to that one request only, never "always allow" rules.
- **CLI:** `claude-manager managers approve <approval-id> --reason "…"` and `managers deny <approval-id> --reason "…"`. `--reason` is required. Also an MCP op for host managers.
- **Audit:** each answer is written to the decision log (who, which worker, tool and command summary, reason, risk). The owner sees it in Logs and the morning report.
- **Identity:** the policy hook can tell the main thread from a subagent by `agent_id`. The host maps the caller session to the approval's manager id. Env markers alone are not enough, because workers share the manager's env.

## Tests
- A worker caller is refused.
- Another session is refused.
- The manager's own approval is refused.
- Off, low, all and sleep-only behave as specified.
- A Block cell can't be overridden.
- The reason is required.
- The decision log is written.
- The setting is owner-only.
