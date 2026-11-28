# v0.7.0 Manager authority: spec

Status: built in v0.7.0 next to "Smart" (PLAN/15 §5.3 points here). This spec records the decisions as they were built.

## 1. Goal

A manager unblocks its own workers without asking the owner, but only inside a scope the owner set. Everything that reaches past that scope still goes through the owner. A worker never prompts the owner directly; only the manager talks to the owner.

Out: grants between managers, grants to the owner's own session, permanent matrix changes by a manager (those stay `request_policy_change`), and grants across machines.

## 2. Model

- **Grant.** `{ id, agentType, agentId?, caps, until, reason, by, at }`.
  - It lifts the worker row's `ask` cell, or its non-read `default` cell, to `allow` for the listed capabilities until `until`.
  - It is stored in `host/grants/<managerId>.json` (`{ version: 1, grants }`, file mode 0600).
  - The host (`src/host/host.grants.ts`) is the only writer. Every write goes through one serial queue and prunes expired grants. The policy hook only reads the file (`findGrant` in `src/policy/policy.grants.ts`).
- **Scope.** `policy.delegation` in `config.json`: `{ enabled, caps, maxTtlMin, managers? }`.
  - It is compiled into the policy snapshot as `delegate`.
  - `grantScope(delegate, managerId, bypass)` gives the capabilities a manager may grant right now.
- **Targets.** A grant names a worker type (the hook's `agent_type`, or the row) and, optionally, one worker's `agent_id`.
  - It never targets `main` or `manager` (`NO_GRANT_ROWS`).
  - It never applies to a shadowed agent file. That file runs as a different row than its name suggests.

## 3. Defaults

| Setting | Default | Range / note |
|---|---|---|
| `delegation.enabled` | `true` | `false` makes the scope empty: no grant applies, existing ones stop matching at once |
| `delegation.caps` | `read, edit, test, shell, web, mcp, git, agents` | every capability except `push`; listing `push` is a 400 |
| `delegation.maxTtlMin` | 720 (12 h) | whole minutes, 1-1440 |
| `delegation.managers` | unset | per-manager caps, intersected with `caps`; at most 64 entries, keys are session ids |
| Grant TTL when none is named | 120 min (`DEFAULT_GRANT_TTL_MIN`) | capped by `maxTtlMin` |
| Hard TTL ceiling | 1440 min (`GRANT_TTL_MAX_MIN`) | the hook ignores a grant that reaches further, whatever the file says |

The default scope is deliberately wide: the owner already chose to run a manager, and every grant is short-lived, audited and revocable. The owner narrows it on the policy page's Authority card.

## 4. Limits

Checked by the host on `grants.set`:

- **Rate.** At most 30 grants per manager per rolling hour (`GRANTS_PER_HOUR`). This is kept in memory, so a host restart resets the window. Over the limit is a 409.
- **Active.** At most 20 unexpired grants per manager (`GRANTS_ACTIVE_MAX`). Over the limit is a 409 "revoke one first".
- **Reason.** Required, 1-300 characters (`GRANT_REASON_MAX`). In the audit line it is cut to 120 printable ASCII characters.
- **Names.** `agentType` and `agentId` must be 1-40 characters of `[A-Za-z0-9_.:-]`.
- **Caps.** Each must be inside the manager's current scope; anything outside is a 400 that names the capabilities. The MCP tool also caps a grant at 4 capabilities and a TTL of 5-1440 minutes.
- **File size.** A grants file over 16 KiB reads as "no grants" in the hook, so the host refuses (409) a write that would cross it.
- **Narrowing.** Narrowing the scope cuts existing grants off at once: `findGrant` re-checks each capability against the current scope.

## 5. Bypass permissions

When the session runs with `permission_mode: bypassPermissions`, the owner has handed responsibility to the manager:

- **Main row (the manager or the owner's session).** An owner-only command (push, publish, deploy, release, `rm -r`) is allowed when it is simple and certain (`owner-only:bypass`). An uncertain one gets no hook decision.
- **Workers.** `push` becomes grantable without being listed in `delegation.caps` (`BYPASS_CAP`). A certain command with a matching grant is allowed (`delegated:<id>`), and an uncertain one asks.
- **Escalation.** Every worker `ask` escalates to a deny that points at the manager. No bypass deny text mentions the owner.
- **The host can't see the permission mode.** It accepts `push` in `grants.set` whenever delegation is on, and the hook honours it only in a real bypass session.

Two floors stay in force even in bypass:

1. **Secrets.** `.env`, keys and credentials are denied for workers, and main is left to the settings deny rules. This is never grantable.
2. **Host control.** Any `claude-manager` subcommand outside the read-only allowlist (`policy.bash.ts`, including `budget set|add` and `triage mode`) is denied for workers and asked for on main. This is never grantable.

The owner's own `push: deny` cell for a row also stays a deny.

## 6. What stays with the owner

- The delegation scope itself (`PUT /api/authority/delegation`, If-Match), the policy matrix, presets and owner-only tokens.
- Permanent changes. A manager files `request_policy_change`; for capabilities inside its scope the tool redirects it to `grant_worker` instead.
- Owner-only actions outside bypass, secrets, and host or policy control.
- Revoking any grant from the dashboard: one grant, or all of them after a confirm.
- Budget limits and triage mode (PLAN/15). An agent can't change them through the CLI either.

## 7. Workers never prompt the owner

- **The hook.** With `snapshot.escalate` (or bypass and an `ask`), a worker outcome that would prompt the owner becomes a deny with rule `escalated:<rule>`. If a grant could lift it, the reason names the exact call.
- **The host.** A worker's stdio `can_use_tool` (the request carries an `agent_id`) is denied at once with `by: "host"`. It never becomes a pending approval.
- **`worker:cm-tools`.** Workers can never call claude-manager's own MCP tools (`mcp__cm__*`: `grant_worker`, `revoke_grant`, `list_grants`, `request_policy_change`, `list_workers`). This deny is never escalated and never grantable.
  - On main they are allowed in the host's own manager child (`CLAUDE_MANAGER_HOST_SESSION` equals the hook's `session_id`), unless `main.mcp` is deny (`main:cm-tools`). Anywhere else, main's `mcp` cell decides.

## 8. Deny texts

These are verbatim (see `policy.escalate.ts`, `policy.agents.ts` and `manager.permission.ts`). None of them echoes the tool input.

- Grantable (normal mode): `claude-manager policy: <type> needs approval for <cap>. Stop and report what you need to your manager; the manager can grant it with grant_worker agentType=<type> caps=[<cap>] (no owner needed).`
- Grantable (bypass): the same text without "(no owner needed)".
- Not grantable (normal mode): `<cause>` + `Stop and report to the manager what you need and why; the manager asks the owner (the manager can file \`request_policy_change\`).`
- Not grantable (bypass): `<cause>` + `Stop and report to the manager what you need and why; the manager decides.` Owner-only in bypass reads "push, publish, deploy, release and rm -r need a grant from the manager."
- Host control (worker, bypass): `this command controls the claude-manager host/policy; workers never run it. Finish the rest of your task without this step.`
- `worker:cm-tools`: `claude-manager policy: workers never call claude-manager's own tools (mcp__cm__*); only the manager does. Finish your task, or end it with a report saying what you need from the manager.`
- Host deny, tool prompt: `claude-manager: workers don't ask the owner. Stop and report what you need to your manager; the manager can grant it with grant_worker.`
- Host deny, question or plan: `claude-manager: workers don't ask the owner. Don't ask here: put it in your report to the manager.`
- `grant_worker` outside the scope: `outside your authority: use request_policy_change (permanent: true) to ask the owner`.

## 9. Audit

- **Grant and revoke.** Each one appends one line to `host/approvals.jsonl` with `kind: "grant"`, `decision: "grant" | "revoke"`, `tool: "grants.set" | "grants.revoke"`, `approval_id` = the grant id, `manager_id`, `agent_type`, `agent_id?`, `caps`, `until` and `reason` (capped).
  - `by` is `manager:<id>` for MCP calls. For dashboard revokes it is `owner:loopback` or `owner:<device id>`. The device id is used instead of the device name, so that no owner-chosen name reaches the audit.
  - A failed append is logged and never blocks the grant.
- **Use.** Each tool call a grant lifted is recorded in `policy_decisions` with rule `delegated:<grantId>`.
- **Dashboard "today".** `GET /api/authority` returns `today: { granted, used }`, counted since local midnight.
  - `granted` counts the grant lines in the audit file and its rotated copy. Grants that have expired or been revoked since still count, and the count works with the host down.
  - `used` counts the `delegated:*` decisions.
  - The response also lists every manager the host knows (`managers`), so the per-manager override can be set before a manager has made any grant.

## 10. Surfaces

| Where | What |
|---|---|
| Host verbs | `grants.set { managerId, agentType, agentId?, caps, ttlMin?, reason, by? } → { grant }`, `grants.list { managerId? } → { grants }`, `grants.revoke { managerId, id? \| all, by? } → { revoked }` |
| Host event | `{ type: "grants", managerId }` after every change, broadcast to every subscriber |
| MCP (manager only) | `grant_worker`, `revoke_grant`, `list_grants` |
| HTTP | `GET /api/authority`, `PUT /api/authority/delegation` (If-Match), `DELETE /api/authority/grants/:managerId/:id`, `DELETE /api/authority/grants` with `{ confirm: true }` |
| Dashboard | Policy page, Authority card: scope checkboxes, max length, per-manager overrides, active grants with Revoke and Revoke all, the bypass note, and "Managers granted N times · M uses today" |

- **Timeouts.** The `grants.*` verbs use the plain 5 s host-call default: a config read and a file write, with no child round trip.
- **Host down.** `GET /api/authority` still answers 200 with `grants: []`, `managers: []` and `hostDown: true`. The DELETE routes answer 503 with `action: "start-host"`.
- **Forget.** Forgetting a manager deletes its grants file. A failure there is logged, because the manager is already gone.

## 11. Acceptance

1. With no `policy.delegation`, a manager can grant every capability except `push`, for 120 minutes by default and at most 720.
2. A grant outside the scope, over the rate limit, or over the active limit is refused with the matching status, and nothing is written.
3. Narrowing the scope, or turning delegation off, stops existing grants from matching on the next hook call.
4. A worker's owner prompt never reaches the owner: neither through the hook (escalation) nor through the host (`by: "host"` deny).
5. In bypass, owner-only actions are grantable to workers and allowed on main. Secrets and host control stay denied, and no deny text sends a worker to the owner.
6. Workers can never call `mcp__cm__*`.
7. Every grant and revoke is audited. The Authority card shows the grants made today, including the ones that have since expired.
