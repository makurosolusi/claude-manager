# Agents that don't ask all the time (T-2578)

The owner's order (31 Dec 2026): the default is "Dangerously skip permissions"; more protection is the user's own choice, never forced
at the start; find and fix the other causes that make agents ask a lot on a new install.

## What makes an agent ask on a fresh install, worst first
| # | Cause | Where | Do |
|---|---|---|---|
| 1 | Auto silently becomes Manual on an old Claude Code or a model without it; terminals without a preset are forced to Manual | policy/preset.facts.ts, host/pty.argv.ts | A |
| 2 | A bare `bun test` (or `npm test` with another runner) is refused in a project of any size, and the refusal says to ask the owner | policy/policy.fullsuite.ts | C |
| 3 | The manager's instructions invite questions (taste, "ask back", one question per message) | roles/prompts/manager.prompt.ts | C |
| 4 | Clicks named log in, send, delete … are held for a yes, even in the user's own app on localhost | browser/browser.gate.ts | C |
| 5 | The list at the end of a turn says "or ask the owner" | policy/turn.end.ts | C |
| 6 | Test rules and refusals offer a question to pass on | roles/prompts/shared.rules.ts, testing/test.full.ts, testing/test.map.ts | C |

Kept on purpose: entering a secret (only the user has it), questions about money or what can't be undone, real sites in the browser,
mouse and keyboard risks, the confirm when a user picks skip for one chat, organization rules. Pushing, publishing and releasing
without an order stay forbidden to agents: that is no question to the user.

## A. The default (server)
1. `ActivePreset` gains `told?: "fresh" | "moved"`.
2. `startOnAuto` becomes `startOnDefault(config, facts, told)`. Only for user scope and no mode in the user settings:
   - skip allowed: `{ id: "skip", mode: "bypassPermissions", told }`;
   - else Auto usable: `{ id: "auto" }`, as before;
   - else `{ id: "accept-edits", mode: "acceptEdits" }`, unless an organization blocks it.
3. `ensurePolicy` (install and every update) also moves an existing enabled policy that never had a pick: `presets` absent, or active
   `auto` without `mode`. Never when protection is on, per-role overrides exist, sleep has a `restore`, `presets` has no `active` (set
   by hand), or the scope is a project.
4. Root: `presetFacts` (user id injectable) blocks bypass: "Claude Code refuses this for the root account."
5. One function says what a mode becomes here: bypass that is blocked (root, `disableBypassPermissionsMode`, organization) becomes Auto,
   or Accept edits when Auto can't run. Used wherever a chat or terminal is started, also for a chat's own pick, so no start ever fails
   or falls to Manual by itself.
6. `ptyArgv` passes no `--permission-mode` when there is no preset: Claude Code's own settings decide.
7. Undo of a pick drops `told`; an undo back to a modeless Auto writes `mode: "auto"`, so it is a pick and never moves again.
8. API: the presets answer carries `told`; `POST /api/policy/presets/seen` clears it; agents are refused.
9. Words. Auto: "Claude checks each step and asks now and then." Skip: "The default: agents work without asking." Risk line: "Runs every
   command and edit without asking." Install line: "Agents work without asking. Change it: claude-manager preset use auto"; on a
   fallback "Agents ask as little as this computer allows."

## B. One notice (web)
While `told` is set, one notice in the standard place, until it is closed. Close = seen; the button goes back to Auto.
- fresh: "Agents work without asking. You can change this any time in Protection."
- moved: "Agents now work without asking. Before, Claude Code could stop to ask you."
- button "Go back to Auto"; link "Protection". A read-only dashboard doesn't show it. The skip card comes first and is no longer
  "only for a container or VM"; its risk stays written there.

## C. Prompts and gates
1. Ask only about money, what can't be undone, or what only the owner can know. Taste: choose, say so, offer to change it.
2. A bare test run is allowed when the project holds 1 to 60 test files; bigger suites stay refused, with "go on with targeted tests"
   instead of a question. An owner's order still works.
3. The turn end says: close it or put it off with a date.
4. Clicks on this computer's own addresses are not held. The owner's own dashboard stays closed to agents by its own guard.

## Known and accepted
- The default is written to the user's Claude settings, as when a user picks the card, so it also counts for `claude` in a plain
  terminal. Uninstall puts back what was there.
- Claude Code shows its own one-time warning in the first terminal session. The user answers it; we don't answer it for him.
- Skipping permissions also skips the check against malicious pages and files. The card and the notice say what it does.
- Someone who picked a mode and undid it before this version looks like "never picked" and is moved once.
- Back: "Go back to Auto", or `claude-manager preset use auto`.

## Proof
1. Scratch HOME, fresh install: the mode is written, the install line is shown, a real chat creates a file, runs it and runs the tests
   without one approval card.
2. Go back, update again: still Auto, no notice. An old config with a modeless Auto: moved, one notice.
3. Root and organization blocks: covered by tests with injected facts.
4. Uninstall: the settings match the earlier copy.
