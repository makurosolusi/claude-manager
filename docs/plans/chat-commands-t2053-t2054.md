# Effort picker and slash commands in the chat box (T-2053, T-2054)

Owner, 2026-12-27: "saat ini di chatbox belum ada pengaturan untuk effort"; "dan perintah /effort tidak berkerja, dan bisa jadi
perintah / [slash] lainnya juga tidak berkerja".

## Measured on Claude Code 2.1.345, chat mode (stream-json), 2026-12-27

- `initialize` lists 82 commands with `argumentHint`; the page only gets the names from `system/init` (`slash_commands`, `skills`).
- `apply_flag_settings {effortLevel}` changes the effort of a running session at once (low, medium, high, xhigh, max, and
  `ultracode` = xhigh plus `ultracode: true`); `null` returns to the default. `get_settings` answers `applied: {model, effort, ultracode}`:
  the real level after a change of effort or model. `--effort <low|medium|high|xhigh|max>` sets it at start.
- `initialize.models[]` carries `supportsEffort` and `supportedEffortLevels`: all five levels for opus, fable, sonnet and haiku.

| Sent | Answer |
|---|---|
| `/effort` | "Usage: /effort <low\|medium\|high\|xhigh\|max\|auto\|ultracode [on\|off]>" and nothing else: what the owner saw |
| `/effort high` | set, this session only; our record does not know it, so it is gone after a pause |
| `/model` | current model and a usage line; `/model haiku` sets it, this session only |
| `/context`, `/usage`, `/cost`, `/mcp`, `/config` | text answers |
| `/clear` | resets the conversation (the page takes it over: a new chat) |
| `/status`, `/help`, `/permissions`, `/plan`, `/export` | "isn't available in this environment." |
| `/fast` | "not available in the Agent SDK" |
| `/doctor` | starts a real agent turn that inspects the machine |

## Decided on the plan below

- A level typed as `/effort high` in any other way in (old session page, CLI) is kept by the host too (built with T-2053), so the first risk below is gone.
- `docs/managers.md` is written after both parts are in; coder A does not touch it.
- `/copy`, `/export` and `/rewind` stay refusals with the nearest thing that works; no new feature for them now.
- A refusal is at most two short sentences, in the language of the page.

## Slash commands: plan

`C/` = `src/web/components/`, `L/` = `src/web/lib/`.

### Recommendation
Add one pure table and a `decide()` function, called from the one place every workspace send passes (`submit`, `C/workspace.composer.tsx:303`) and from the menu's pick. The live chat and the new chat each pass in small handlers. No host change, no dependency. Start after the effort work is committed, because both touch the same files.

**Where I differ from the brief**
- `/usage` and `/cost` stay Claude's: they already answer in the chat.
- `/memory` opens the CLAUDE.md tab, which is what that command edits.
- `/rename` without a name asks for one: the title editor's state sits in the frame, out of the box's reach.

### (a) Commands

| Command | What happens |
|---|---|
| `/effort [level]` | Picker `C/workspace.chips.tsx:199` (phone `:188`), or set |
| `/model [haiku, sonnet, opus, default]` | Picker `:198` (phone `:187`), or set; choices from `L/budget.model.ts:58` |
| `/permissions` | Mode picker `:200` (phone `:189`) |
| `/plan [text]` | Plan mode on; then sends the text, if any |
| `/clear`, `/new`, `/reset` | New chat, as today |
| `/rename <name>` | `rename`, `L/managers.client.ts:152` |
| `/btw <question>` | Side question (`onAside`) |
| `/status` | Overview, same action as `C/workspace.active.header.tsx:6` |
| `/tasks` | `TASKS_ROUTE`, `L/tasks.route.ts:62` |
| `/help` | Box becomes `/`, so the list shows |
| `/resume`, `/continue` | `#/sessions` |
| `/config`, `/mcp`, `/hooks`, `/skills`, `/plugin`, `/memory` | `claudeHref(tab)`, `L/claude.params.ts:26` |
| `/agents` | `#/agents` |
| `/keybindings` | `openShortcuts()`, `C/shortcuts.sheet.tsx:9` |
| `/login`, `/logout` | Sign-in place that `C/workspace.signin.tsx` uses (target not verified) |
| `/context`, `/compact`, `/init`, `/review`, `/security-review`, `/usage`, `/cost`, `/doctor` | Claude |
| Skills, custom commands, `/division`, `plugin:name` | Claude |
| `/fast` | Not available; suggest `/effort low` or `/model haiku` |
| `/export` | Not available; suggest asking Claude to write the chat to a file |
| `/copy` | Not available; suggest selecting the answer and copying it |
| `/rewind` | Not available; suggest asking Claude to undo it |
| `/exit`, `/quit` | Not needed; suggest just leaving the page |
| `/add-dir`, `/vim`, `/theme`, `/ide`, `/terminal-setup`, `/statusline`, `/sandbox` | Not available; "works only in the terminal" |

Not every built-in is confirmed: coder A compares this table with the 82 measured names. **Safety rule:** a "not available" name that Claude lists in `meta` goes to Claude, so a wrong row never blocks a real command.

### (b) Modules and data
New `L/workspace.commands.ts` (pure, words in English and Indonesian):
```ts
type Picker = "model" | "effort" | "mode";
type Deed = "model" | "effort" | "plan" | "rename" | "status";
type Done = { ok: true; say?: string } | { ok: false; why: string };
type Handlers = Partial<Record<Deed, (value: string | null) => Promise<Done>>>;
type Decision =
  | { to: "claude" } | { to: "open"; picker: Picker } | { to: "go"; href: string }
  | { to: "run"; deed: Deed; value: string | null; send?: string }
  | { to: "box"; act: "clear" | "help" | "shortcuts" | "aside"; arg: string }
  | { to: "refuse"; say: string } | { to: "unknown"; say: string };
decide(text: string, meta: ChatMeta, can: Handlers): Decision | null; // null = not a command
```
- `value: null` means default or Auto. A deed with no handler gives `refuse`.
- **Paths:** a second `/` in the first word gives `null`. So does a root folder name (`tmp`, `etc`, `usr`, `var`, `opt`, `home`, `bin`, `dev`, `Users`, `Applications`, `Library`, `Volumes`, `private`), unless `meta` lists it.
- **Unknown name:** `unknown` only when `meta` has a list; otherwise it goes to Claude as today.
- `WorkspaceComposer` gets one new prop: `commands?: Handlers`.
- `openOption(box, picker)` in `C/workspace.composer.menu.tsx` finds `[data-chat-option=…]` inside this box, then focuses and clicks it like `openParked` (`:47`). The attribute is needed because the ids come from `useId`.

### (c) Tasks
A writes the types above first; then both work in parallel.

### Coder A: table, menu, box
**Owns:** `L/workspace.commands.ts` (new), `L/workspace.commands.use.ts` (new, the run logic, so the 464-line composer does not grow), `L/workspace.slash.ts`, `C/workspace.slash.tsx`, `C/workspace.composer.lists.tsx`, `C/workspace.composer.tsx`, `test/web.workspace.commands.test.tsx` (new), `test/web.workspace.test.ts`, `test/web.workspace.box.signs.test.tsx`, `docs/managers.md`, `changes/chat-commands.new.md` (new).

**Build:** replace the `/clear` special cases (composer `:305`, lists `:60`) with `decide()`, before the `canSend` check. Refusals use the red `notice` line; confirmations use a `role="status"` line in the same spot.

1. `/effort` + Enter or Send button: picker opens, box empty, nothing sent.
2. `/effort high`: box clears and "Effort: High" shows only after the host accepted, also while Claude works. If it fails, the reason shows and the text stays.
3. `/model gpt`: sentence with the valid choices; text stays; nothing sent.
4. `/nosuch`: "No command /nosuch. Closest: … Press Send again to send it anyway." The same text again goes to Claude.
5. `/Users/bip/x` and `/tmp is full` go to Claude unchanged.
6. `/plan fix the login`: if the box can't send, refuse before changing the mode. Otherwise set the mode, put the words in the box, and submit from an effect after the next render, so a new chat starts with the new mode.
7. Own commands clear only the text: pictures, mentions and the reply stay. Text typed while waiting is not wiped, and a second Enter does not run the command twice.
8. Read-only: links and `/help` work; changes give the read-only sentence.
9. Claude's commands, `/division`, `/compact <text>` and `a:b` go out unchanged.
10. Menu:
    - Ours are always listed, also in a new chat; unavailable ones are left out.
    - Rows show the argument hint and description, and the active row scrolls into view (as `C/command.palette.body.tsx:55`).
    - Tab completes. Enter runs ours; for Claude's it completes, or sends if the name is already whole. Esc closes.
    - Built-ins use our words. Custom commands and skills use the existing list behind `claude.commands` (`src/control/ops.system.ts:57`; response shape not verified), read once when the menu first opens. If that fails, show the name only.

**Test:** `bun test test/web.workspace.commands.test.tsx test/web.workspace.test.ts test/web.workspace.box.signs.test.tsx test/side.question.test.tsx`

### Coder B: pickers and handlers
**Owns:** `C/workspace.chips.tsx`, `C/workspace.composer.menu.tsx`, `C/workspace.active.foot.tsx`, `C/workspace.active.data.tsx`, `C/workspace.new.tsx`, `L/workspace.effort.ts`, `L/smart.client.ts`, `L/workspace.commands.run.ts` (new, builds the handlers), `test/web.workspace.commands.run.test.tsx` (new), `test/web.workspace.effort.test.tsx`.

**Build:** `onModel` (`smart.client.ts:98`), `useEffortPick.onPick` (`workspace.effort.ts:67`) and `useModePick.change` (`active.data.tsx:77`) return nothing today. Give each a `set()` that resolves to `Done`; the buttons use it too.

1. `data-chat-option` sits on the desktop buttons and the phone's parked ones. With two chats mounted, only this box's picker opens.
2. Live chat: model, effort, plan, rename and status work, and the buttons show the new value. The project's last pick is remembered only after success.
3. A failed command shows its reason once, not also in the strip above.
4. Paused chat: the value is saved; the confirmation says it applies when the chat starts again.
5. New chat: model, effort and plan set the local picks; rename and status have no handler.
6. Central: the same, but no rename.
7. Existing gap: a failed model pick is silent in the Workspace, because `modelError` is drawn only in `C/manager.session.header.tsx:113`. Add it to the strip at `foot.tsx:125`.
8. "Don't ask" is never set by a typed command; the picker keeps its confirm.

**Test:** `bun test test/web.workspace.commands.run.test.tsx test/web.workspace.effort.test.tsx test/web.workspace.agent.test.tsx`

After merging: `claude-manager test --changed`.

### Other ways in
- **Phone page, Central:** same composer, so covered.
- **Telegram:** a typed `/effort` gets Telegram's own help text and never reaches Claude (`src/telegram/telegram.inbound.ts:320`, `:296`). No change.
- **Old session page and CLI:** they send raw text. No change; see risks.

A pending reply is already safe: `L/chat.reply.ts:122` sends `/…` without the quote and keeps the reply waiting.

### (d) Risks, rollback, left out
- `/effort high` from the old session page or CLI still lasts only until a pause, and the buttons don't show it. If that matters, add a host rule later.
- A future Claude command with one of our names is hidden by ours; fix it by removing its row.
- What Claude answers to an unknown command sent anyway was not measured.
- **Rollback:** revert the commits; no stored data or schema changes.
- **Left out:** argument suggestions in the menu, a chat export, and an `initialize` request on the host for Claude's own descriptions (so other commands may show only a name).

No owner question blocks this.