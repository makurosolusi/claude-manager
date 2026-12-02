# Ecosystem overview: claude-manager + agent-market

Status: plan, waiting on owner decisions D1–D12. Date: 2026-12-02.
Inputs: `PLAN/research.divisions.md`, `agent-market/research/market.landscape.md`, `agent-market/research/agent.types.md`.
Detail plans: `plan.hire-divisions.md`, `plan.agent-types.md`, `plan.market-client.md` (this repo) and `agent-market/PLAN/plan.market.md`.

## Big picture

```
agent-market (online)                      claude-manager (local)
AI builder → lint/scan → signed publish    Market page / CLI ── hire (sha256 + signature) ──┐
browse · counts · comments · ratings       plugins / project files ── hire ─────────────────┤
/.well-known + /v1 API  ◄── fetch ──────                                                    ▼
                                           POOL ── assign ──► DIVISIONS (manager file each, Agent(roster))
                                                               └── JOBS (task/schedule/loop) woken by host tick
```

## Corrected flows (where the owner's idea changed)

1. **One vocabulary for every source.** *Hire* = copy an agent (plugin, project file or market) into claude-manager's **pool** as an official, editable agent with provenance and upstream tracking. *Assign/unassign* = add to or remove from a division roster (the owner's "fire from a division"). *Fire* = remove from the pool and every roster; an edited copy is backed up first. Presets are disabled, never fired.
2. **Divisions are rosters over one pool.** Each division gets a generated manager file whose `tools` lists `Agent(coder, tester, …)`, so Claude Code itself blocks out-of-roster spawns. No divisions = today's behaviour (implicit **Default**).
3. **Run type belongs to a job, not the agent.** A job = agent + project + brief + type (`task`, `schedule`, `loop`) + caps. A host tick wakes the division manager, which delegates as usual, so permissions, budget and the worker UI keep working.
4. **The market never runs anything.** It is a signed catalogue plus a social layer; market agents are worker-type and type-free in v1.
5. **Trust is local.** The client verifies sha256 + Ed25519, shows risky tools, drops hooks/mcpServers/permissionMode, and disables revoked versions. No "safe" claims.

## v1 vs later

| Area | v1 | Later |
|---|---|---|
| Hire | plugin + file agents → pool, upstream diff | plugin subfolders |
| Divisions | config, manager file per division, `Agent(...)` roster, templates, project default | super-manager, division budgets |
| Jobs | task, schedule, loop, caps, Jobs page | trigger, monitor, cron syntax |
| Market client | add URL, browse, hire/update/fire, revocation, offline cache | opt-in auto-update |
| agent-market | GitHub login, AI builder, lint/scan gate, signed versions, counts, comments, ratings, reports, PNG icons | Sigstore, AI/SVG icons, evals, paid, Postgres |

## Phases, order and dependencies

| Phase | What | Depends on | Can run in parallel with |
|---|---|---|---|
| P0 | Spike: does `Agent(a, b)` in a `--agent` manager's `tools` block other spawns, and hide them from the list? Which frontmatter keys survive a copy? | none | P4a |
| P1 | Hire externals → pool (`origin` on custom roles) | P0 (frontmatter part) | P3, P4 |
| P2 | Divisions | P0 (roster part), P1 (pool rows) | P3, P4 |
| P3 | Jobs: task/schedule/loop | none (uses existing host ticks) | P1, P2, P4 |
| P4a | Market contract: `market.json` schema, `/v1` shapes, signature format, fixtures shared by both repos | none | everything |
| P4b | agent-market M1–M3 (read API + signing, auth + publish, social + AI builder) | P4a | P1–P3 |
| P5 | Market client in claude-manager | P1 (hire core), P4a (contract; codes against fixtures), P4b M1 for live QA | P2, P3 |
| P6 | Docs, CHANGELOG, release (one writer at the end) | P1–P5 | none |

Release cut: P1+P2 can ship as one minor; P3 as the next; P5 ships once agent-market M1 is live.

## Owner decisions (defaults apply if the owner says nothing)

| # | Decision | Recommended default | Why |
|---|---|---|---|
| D1 | Hire = copy into the pool with provenance; never touch or disable the original | Yes | Claude Code's own docs suggest copying; the original file is not ours |
| D2 | Drop `hooks`, `mcpServers`, `permissionMode` when hiring (plugins and market) | Drop | They were ignored for plugin agents anyway; keeping them silently raises trust |
| D3 | Division manager = generated agent file per division (not a runtime setting on one manager) | Per-division file | Only a file lets Claude Code enforce the roster natively; `run --agent` already exists |
| D4 | One shared pool, an agent may sit in several divisions | Yes | Avoids duplicate copies and upstream drift |
| D5 | Security template: red/blue/purple/white as stable teams; yellow/green/orange optional labels; red work needs an owner-approved scope | Yes | Only those four have agreed definitions |
| D6 | Super-manager over division managers | Not in v1; the owner coordinates | Multi-agent runs cost ~15x; prove one level first |
| D7 | Run type lives on a job; v1 types = task, schedule, loop | Yes | Reuses the existing reminder tick and manager wake; trigger/monitor later |
| D8 | Unattended job runs may push/deploy | Never in v1 (Ask cells resolve as deny) | A cron should not ship code without a human |
| D9 | Job caps: max 20 runs, 30 min per run, $1/day per job, expire after 7 days, pause after 2 failures, at most 2 concurrent | Yes, owner-raisable per job | Loops and schedules multiply spend |
| D10 | Who may publish to agent-market | Anyone with a GitHub login; first 3 publishes per author go to a review queue | Open growth with a cheap brake on abuse |
| D11 | Market v1 scope: free, worker agents only, no manager/division packs, no marketplace.json export | Yes | Keeps the trust model to one file per agent |
| D12 | "Who downloaded" | Public count always; names only for logged-in users who opt in (default off) | Privacy by default; still meets the owner's wish |
