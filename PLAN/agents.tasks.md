# Agents upgrade: implementation tasks

Status: ready to dispatch once the owner answers D1–D4. Inputs: `agents.research.md`, `agents.prompts.md`, `agents.new.md`, `agents.persona-ui.md`.
Branch: `feature/agents-v2` (one branch; each task commits under its own scope after review).

## Owner decisions (defaults apply if the owner says nothing)

| # | Decision | Recommended default |
|---|---|---|
| D1 | Add **tester** and **debugger** (8 → 10 presets)? | Yes, both |
| D2 | Ship per-role `effort` in agent frontmatter (overrides the session effort for that worker)? | Yes, with the values in `agents.research.md` §2.5; editable per role like the model |
| D3 | Keep nicknames out of prompts (UI only; prompts get one "Character" line)? | Yes |
| D4 | Custom roles get the shared working rules appended automatically? | No. Opt-in through a `{{WORKER_RULES}}` placeholder they can type, so existing custom prompts don't change. |

## Waves

- **Wave 1 (parallel):** T1 (prompts and roles, server side) and T2 (persona data, avatar, colour tokens).
- **Wave 2 (parallel, after wave 1 is merged):** T3 (list page) and T4 (detail page and editor). Both read `roles.persona.ts` and the new `AgentAvatar` from T2, and the `default_changed` field from T1.

No file appears in two tasks. Workers don't commit, push or switch branches.

---

## T1: prompts, presets, render, effort, `basedOn` (coder, sonnet)

**Owns**
- `src/roles/roles.presets.ts`: metadata only (name, tier, colour, description, tools, effort). Re-export `RM_RULE`, `STEWARD_BACKUP_RULE` and `STEWARD_DIFF_RULE` from their new home, so imports and tests keep working.
- `src/roles/prompts/` (new folder, one file per role, each under 200 lines): `shared.rules.ts` (`SCRIPT_RULE`, `RM_RULE`, `WORKER_RULES`), `manager.prompt.ts`, `architect.prompt.ts`, `researcher.prompt.ts`, `coder.prompt.ts`, `reviewer.prompt.ts`, `writer.prompt.ts`, `steward.prompt.ts`, `releaser.prompt.ts`, `tester.prompt.ts`, `debugger.prompt.ts`. Why split: the full set is about 45k characters, over the 20k-per-file hard limit.
- `src/roles/roles.render.ts`: the `{{REPORT_DETAIL}}` placeholder from `canEdit` (see `agents.prompts.md` §1.2), the `{{WORKER_RULES}}` placeholder (for D4), and an `effort:` frontmatter line when set.
- `src/config/config.roles.ts`: `effort` override field (validated against `low|medium|high|xhigh|max`) and `basedOn?: string` on `RoleOverride`. Set `basedOn` when a prompt override is saved.
- `src/roles/roles.service.ts`, `src/server/agents.types.ts`, `src/server/agents.write.api.ts`, `src/agents/agents.catalog.ts`: pass `effort` through, and expose `default_changed: boolean` on `AgentDetail` (true when `basedOn` is set and differs from the sha256 of the current default prompt).
- `src/commands/roles.edit.ts`: an `--effort` flag, if the CLI edits roles field by field (follow the existing `--tier` pattern).
- Tests: `test/roles.test.ts`, `test/roles.presets.brain.test.ts`, `test/roles.overrides.test.ts`, `test/roles.edit.test.ts`, `test/roles.edit.parity.test.ts`, and a new `test/roles.prompts.test.ts`.

**Do**
1. Paste the prompts from `agents.prompts.md` and `agents.new.md`. For the manager's "[unchanged text]" sections, copy today's text byte for byte.
2. Add the tester and debugger presets (D1) with the tools, tiers and colours from `agents.persona-ui.md` §1.1.
3. Render rules: workers get `WORKER_RULES` appended after their own prompt; the manager doesn't.

**Tests (real assertions)**
- Every preset worker's rendered file contains `STATUS: DONE | PARTIAL | BLOCKED | FAILED`, "You report to your manager, never to the owner.", the SCRIPT_RULE text and `RM_RULE`.
- Read-only roles (architect, researcher, reviewer, releaser) render "under a \"Details\" heading" and **not** "write long details to a file". Editing roles render the file sentence. Update the existing pinned test at `test/roles.test.ts:136` to match.
- The manager still contains every string pinned today (list below), plus "## Do, delegate or ask" and "## Verify, don't trust".
- Each worker prompt is 300–900 words (the manager is at most 1,600). This pins the "not bloated" goal.
- Description budget: all descriptions together are under 2,000 words.
- Effort renders `effort: high` for the reviewer, and the line is absent for the manager. Invalid effort → `CliError`.
- `default_changed`: false with no override; false right after saving an override; true after the default prompt hash changes (stub the default).
- The colour-uniqueness test is updated per `agents.persona-ui.md` §1.1.

**Verify:** `bun test test/roles* test/dashboard.agents*` and `bun run typecheck`.

## T2: persona data, avatar, colour tokens (coder, sonnet)

**Owns**
- `src/roles/roles.persona.ts` (new, pure): `PERSONAS` and `personaOf(name)` from `agents.persona-ui.md` §1 and §2.5. Interface (fixed now, so T3 and T4 can code against it):
  ```ts
  export interface Persona { nickname: string; title: string; tagline: string; tone: string; goodFor: [string, string, string]; notFor: { text: string; role: string } | null; }
  export function personaOf(name: string, kind?: "preset" | "custom" | "external"): Persona;
  ```
- `src/web/lib/agent.avatar.ts`, `src/web/components/agent.avatar.tsx` (+ `agent.avatar.parts.tsx` if needed). The props API stays as it is today.
- `src/web/lib/icon.map.ts` (`ROLE_ICON.tester`, `ROLE_ICON.debugger`), `src/web/lib/color.tokens.ts` (slots 7–10; `PRESET_SLOTS` gains steward, releaser, tester and debugger), `src/web/index.css` (`--role-7…10`, `--bot-*` tokens, light and dark, the reduced-motion guard).
- Tests: `test/web.agent.avatar.test.ts` (rewrite), `test/web.color.test.ts`, and a new `test/roles.persona.test.ts`.

**Tests**
- `avatarKind` covers all 10 presets; custom, built-in and `main` (without the manager flag) → default.
- Each kind renders a distinct `data-avatar` and `data-accessory`; `size < 30` drops the `data-detail` shapes.
- Accessibility: `aria-label="Cody, the coder"` when not decorative; `aria-hidden` when decorative; a custom role gets `"<name> agent"` and its first letter.
- Every preset has a persona; nicknames are unique; every `notFor.role` is a real preset name.
- Colour contrast checks for the new tokens, light and dark (reuse the existing colour test helper).

## T3: Agents list page (coder, sonnet; wave 2)

**Owns** `src/web/components/agent.card.tsx`, `src/web/components/agents.team.header.tsx` (new), `src/web/pages/agents.page.tsx`, `src/web/components/agents.hierarchy.tsx`, `src/web/components/agent.name.cell.tsx`, `src/web/components/agents.list.tsx`, and the tests `test/web.agents.test.ts`, `test/web.agents.hierarchy.test.ts`, `test/web.agents.owner.test.tsx`.

**Do** `agents.persona-ui.md` §3: team header strip, card grid with a 96 px avatar, nickname, role chip, tagline, three facts, ownership badge including "New default available" (from `default_changed`), a kebab with the existing actions, and the skeleton, empty, error, disabled and phone states. `agentFacts` stays exported for compare and detail; the card shows a three-fact subset.

**Tests:** the card renders nickname + role + status for a preset and a custom row; a disabled row has the "Off" badge; the empty state shows the install command; no nested interactive elements (no `<button>` inside `<a>`); a phone-width class is present on the card row layout.

## T4: Agent detail page and editor (coder, sonnet; wave 2)

**Owns** `src/web/pages/agent-detail.page.tsx`, `src/web/components/agent.panels.tsx` (move `PromptPanel` out into `agent.prompt.panel.tsx` if the file passes 150 lines), `src/web/components/agent.job.panel.tsx` (new), `src/web/components/agent.default.banner.tsx` (new), `src/web/components/agent.form.text.tsx`, `src/web/components/agent.form.fields.tsx`, and the tests `test/web.agent.form.test.ts`, `test/web.agent.reset.test.ts`, plus a new `test/web.agent.detail.test.tsx`.

**Do** `agents.persona-ui.md` §4: hero with the 160 px avatar, Job panel, prompt outline with the shared block collapsed, word and token counts, tool groups in plain words, the "newer default" banner with Compare (`src/web/lib/line.diff.ts`), Use new default (existing reset), and Keep mine (PATCH that sets `basedOn`; T1 exposes it through the existing PATCH route, so coordinate the field name `based_on` now), and the editor hints.

**Tests:** the hero has an `h1` with nickname and role; the Job panel lists three items and a "Don't hand me" link to the right role; the banner shows only when `default_changed`; the outline lists the `##` headings of a sample prompt; the shared block is collapsed by default.

---

## Browser QA checklist (tester, after wave 2; isolated browser profile, `bun run dev` dashboard)

1. `#/agents`: 10 cards (with D1), each with a distinct face; nicknames match roles; no clipped avatars at 96 px.
2. Light ↔ dark (OS and `data-theme`): every bot is visible, the screen stays dark, the accessory outline shows on both backgrounds.
3. Phone width 375 px: one column, no horizontal scroll, kebab tap target ≥ 44 px, header strip stacks.
4. Disable an agent → greyscale avatar + "Off"; enable → restored.
5. Detail page for coder: 160 px hero, Job panel, prompt outline links jump, shared rules collapsed, copy works.
6. Edit the coder prompt and save → "Edited by you". Simulate a changed default (dev build with an edited preset) → banner; Compare shows the diff; Keep mine hides the banner; Use new default resets.
7. 20 px avatars in sessions, managers, worker rows, palette and policy decisions: recognisable, not cut off.
8. Keyboard only: tab through cards and the kebab; focus rings visible; the screen reader name of the avatar is announced only where it isn't decorative.
9. `prefers-reduced-motion: reduce`: no blink.
10. Read-only mode (`useWriteMode` false): no kebab or Edit; the badge shows.
11. Close the browser and stop the dev server afterwards.

CLI QA: `claude-manager install --dry-run` shows `update` for the 8 changed files and `create` for tester and debugger; then apply; `claude-manager roles` lists 10; the `tester.md` frontmatter has `effort:` (D2) and `color: orange`.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Changed preset prompts alter every installed agent file. Unedited files show `update` (fine). Files the owner hand-edited show `conflict` and need `--force`, which backs them up (`install.service.ts` ~L108). | The release note says "agent prompts upgraded; hand-edited agent files are kept until you re-apply with --force (a backup is made)". The dashboard banner from T4 covers config overrides. |
| Owner prompt overrides in `config.roleOverrides` replace the whole default, so owners with overrides silently miss the upgrade. | `basedOn` + `default_changed` + the banner (T1/T4). Never auto-merge. |
| Tests pin exact strings. | Keep these verbatim: "Do quick checks yourself when they take 1–3 steps and produce short output", "your context is precious", "Write owner-intent documents yourself", "## Authority", "Controlling workers", "list_workers", "unsafe", "Owner orders to change Claude config (CLAUDE.md files, memory) go to the steward.", `claude-manager brain add "<text>" --section <s> [--why "<why>"]`, "brain done <id>", "## Replying to the owner" and its 3 pinned bullets, the steward rules, "You report to your manager, never to the owner.", the SCRIPT_RULE text, `RM_RULE`. Only the "write long details to a file" pin changes, and only for read-only roles. |
| A name clash with an owner's own `tester.md` or `debugger.md`. | The existing `skipped` logic keeps the owner's file; the UI shows it as theirs. |
| The colour-uniqueness test breaks with 10 presets. | Planned change in T1 (§1.1 of the persona doc). |
| `effort` in frontmatter overrides the owner's session effort for workers. | D2; per-role override; the manager is never set; the env var `CLAUDE_CODE_EFFORT_LEVEL` still wins (S1). |
| Longer prompts cost more per call. | Workers are about 450–900 words each (+350–500 tokens per worker call); the word-count test caps growth. |
| Description budget and routing overlap. | Each description has a "not for … (→ role)" clause; the budget test. |
| The avatar redesign touches 23 call sites. | Same props API; QA item 7. |
| Persona files growing into god files. | One persona file under 100 lines; the avatar split into parts if over 150 lines. |

## Done when

All four tasks are merged on `feature/agents-v2`; `bun test` and `bun run typecheck` pass; a reviewer returns APPROVE; the browser QA checklist passes with screenshots; the CHANGELOG has the user-facing entry (by the writer, once at the end).
