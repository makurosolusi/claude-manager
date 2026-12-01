# Agents: personas, avatars and UI/UX

Status: proposal. Implementation split is in `agents.tasks.md` (T2 avatar + persona data, T3 list page, T4 detail page).
Owner rules that apply: easy enough for a monkey, fewer layers, English product text, reuse existing code and deps, no new dependency (inline SVG only), no copyrighted characters.

## 1. Personas

The role name stays the id everywhere (files, CLI, policy, logs). The persona is a **display layer**: a nickname, a face, a colour and a one-liner. Nicknames start with the role's first letter, so `coder` → **Cody** is learned in one glance.

| Role | Nickname · title | Personality (one line, shown in UI) | Tone of its UI copy | Signature colour (light / dark) | Claude Code `color` | Avatar features |
|---|---|---|---|---|---|---|
| manager | **Max** · the Conductor | "Sees the whole board and gives every bot one clear job." | calm, decisive | violet `#7544cd` / `#a78bfa` | purple | headset with mic, tie, small antenna with a star tip |
| architect | **Archie** · the Planner | "Draws the map before anyone digs." | pragmatic | blue `#2563eb` / `#60a5fa` | blue | hard hat, square visor eyes, pencil behind the "ear" bolt |
| researcher | **Rita** · the Scout | "Finds the answer and shows where it came from." | curious, brief | cyan `#0891b2` / `#22d3ee` | cyan | big round lens eyes (one larger), radar-dish antenna |
| coder | **Cody** · the Builder | "Ships the smallest change that works, with tests." | focused | green `#16a34a` / `#4ade80` | green | headphones, `< >` chevron eyes on the screen |
| reviewer | **Remy** · the Inspector | "Reads what others wrote and finds what would break." | skeptical, fair | orange `#ea580c` / `#fb923c` | orange | monocle over the right eye, raised brow, check mark on the chest |
| writer | **Wren** · the Scribe | "Makes it clear, short and true." | plain-spoken | amber `#ca8a04` / `#facc15` | yellow | quill-feather antenna, soft smile |
| steward | **Stu** · the Keeper | "Changes your config exactly as you asked, with a backup." | careful | pink `#db2777` / `#f472b6` | pink | key-shaped antenna, bow tie, calm half-closed eyes |
| releaser | **Rex** · the Launcher | "Lifts off only when every gate is green." | methodical | red `#dc2626` / `#f87171` | red | flight helmet with a fin, chin strap |
| tester (new) | **Tess** · the Checker | "Runs it like a user and pins every bug as a test." | thorough | teal `#0d9488` / `#2dd4bf` | orange (shared, see §1.1) | safety goggles pushed up, checkbox badge on the chest |
| debugger (new) | **Doc** · the Detective | "Won't call it fixed until the cause is proven." | patient | indigo `#4f46e5` / `#818cf8` | red (shared, see §1.1) | headlamp beam, one squinting eye, small bug on the shoulder |
| custom role | **<Name>** · Custom agent | the role's own description | — | hashed `EXT` palette (existing) | as set | generic bot; the first letter of the name on its screen |
| built-in / plugin | the agent's name | its description | — | neutral grey | — | generic bot with a dotted outline (not one of yours) |

Colour notes:
- Light values meet 4.5:1 for text on white and dark values meet it on the app's dark background. Check them with the existing `test/web.color.test.ts` approach.
- The manager to writer hues match today's `--role-1…6` slots. Four new slots (`--role-7…10`) cover steward, releaser, tester and debugger. Today steward and releaser fall back to hashed "custom" colours (`PRESET_SLOTS` in `src/web/lib/color.tokens.ts` stops at writer), which is a small existing bug this fixes.

### 1.1 Claude Code colour clash

Claude Code accepts only 8 frontmatter colours, and `test/roles.test.ts` requires them to be unique. With 10 presets two must repeat. Proposal: tester shares **orange** with reviewer (both QA) and debugger shares **red** with releaser. This only affects the terminal; the dashboard uses the signature colours. The test changes to "unique among the original 8; tester and debugger may share".

### 1.2 Persona in prompts

Prompts get one functional **Character** line (see `agents.prompts.md`). Nicknames stay out of the prompts: they cost tokens, add nothing to behaviour and would show up in reports. Owner decision D3.

## 2. Avatar system (inline SVG, no dependency)

Replaces the current blob-with-badge in `src/web/components/agent.avatar.tsx`. The API stays the same (`role`, `size`, `decorative`, `manager`, `className`), so all 23 existing call sites get the new faces for free.

### 2.1 Construction (viewBox `0 0 64 64`)

1. **Head**: rounded square `x=10 y=16 w=44 h=38 rx=12`, filled with `var(--bot-<role>)`.
2. **Face screen**: inner rounded rect `x=16 y=24 w=32 h=20 rx=7`, filled with `var(--bot-screen)` (near-black in both themes, so the "robot screen" reads everywhere).
3. **Eyes**: in `var(--bot-eye)` (light). Each role has its own shape: round, square, chevrons, lens, squint and so on. This is what makes the bots recognisable at small sizes.
4. **Ear bolts**: two small circles at the head sides.
5. **Accessory**: one per role (hat, headset, antenna, monocle and so on) on a second layer, stroked with `var(--bot-ink)` so it stays visible on light and dark backgrounds.
6. **Body hint** (optional): a short neck plus a shoulder bar carrying the chest mark (tie, check, checkbox, bow tie).

Rules: a 2.5 px stroke at the 64 grid, round joins, no gradients, no text (except the custom-role letter), at most about 12 shapes per bot. It must look like one family.

### 2.2 Sizes

| Size | Where | Detail |
|---|---|---|
| 20–28 px | table rows, chips, palette | `mini`: head, screen, eyes and the accessory silhouette; detail shapes (`data-detail`) are hidden |
| 32–64 px | hierarchy, session headers | full |
| 96 px | list cards | full, on a tinted disc `var(--bot-<role>-bg)` |
| 160 px | detail hero | full plus the tinted disc; optional idle blink |

`mini` turns on automatically when `size < 30`. No prop is needed.

### 2.3 Theme and motion

- Tokens live in `src/web/index.css` beside `--role-*`: `--bot-<role>`, `--bot-<role>-bg`, `--bot-screen`, `--bot-eye`, `--bot-ink`, with light and dark values in the same places `--role-*` uses today: `:root`, `@media (prefers-color-scheme: dark)` guarded by `:root:not([data-theme="light"])`, and `:root[data-theme="dark"]`.
- Motion: one CSS eye-blink (opacity on the eyes, every ~6 s) only on the 160 px hero, and none under `prefers-reduced-motion: reduce`. Nothing else animates.

### 2.4 Accessibility

- `decorative` (the name is beside the avatar) → `aria-hidden`. Otherwise `role="img"` with `aria-label="Cody, the coder"`. For custom agents: `"<name> agent"`.
- Never the only signal: every avatar sits next to visible text.
- Colours are not the only difference: each bot also has its own eye shape and accessory, which covers colour-blind users.

### 2.5 Files

- `src/roles/roles.persona.ts` (new, pure, no node imports, so the browser bundle can import it like `model.ids.ts`): `PERSONAS: Record<presetName, { nickname, title, tagline, tone, goodFor: string[3], notFor: { text, role } }>` plus `personaOf(name)` with a fallback for custom and external agents. About 80 lines.
- `src/web/lib/agent.avatar.ts`: drop `AVATAR_BADGE` (lucide badges), add the `tester` and `debugger` kinds, and export per-kind face specs if it keeps the component under 150 lines.
- `src/web/components/agent.avatar.tsx`: the new drawing. If it grows past ~150 lines, split it into `agent.avatar.parts.tsx` (accessories) and keep the component small.
- `src/web/lib/icon.map.ts`: add `ROLE_ICON.tester` (`ClipboardCheck`) and `ROLE_ICON.debugger` (`Bug`). Both are already in `lucide-react`.
- `src/web/lib/color.tokens.ts` and `src/web/index.css`: slots 7–10 and the `--bot-*` tokens.

## 3. Agents list (`#/agents`, "Your team" tab)

Goal: open the page and in two seconds know who is on the team, what each bot is for, and whether it's on.

### 3.1 Layout

- **Team header strip** (replaces nothing; sits under the tabs): Max (manager) on the left at 96 px with "Your manager" and status, and a one-line summary on the right: "9 workers · 8 active · est. $X in 30 days".
- **Card grid**: `grid-cols-[repeat(auto-fill,minmax(280px,1fr))]`, gap 16. Each card shows:
  - 96 px avatar on a tinted disc (64 px on phones), top left.
  - **Nickname** (text-lg, semibold) + role chip (`coder`, monospace) + status badge.
  - Tagline (one line, muted).
  - "Good for:" the first `goodFor` item.
  - Three facts only: Model (tier → model), Last used, 30-day cost. Everything else moves to the detail page.
  - Ownership badge: `Preset` · `Edited by you` · `Your custom agent` · `From plugin X`. Plus `New default available` (info tone) when §4.3 applies.
  - Footer: a primary link "Open" (the whole card title is the link; no nested buttons inside a link) and a kebab menu (Edit, Disable or Enable, Compare, Delete for custom agents) built on the existing `popover` and `AgentActions`.
- The **hierarchy** (`agents.hierarchy.tsx`) keeps its place but uses 40 px avatars plus nicknames.
- The table view (`agents.list.tsx` view toggle) stays; its name cell (`agent.name.cell.tsx`) shows the 24 px mini avatar + nickname + role.

### 3.2 States

- Loading: skeleton cards with the same footprint (circle + 3 lines), `aria-busy`.
- Empty (team): the Max avatar at 96 px, "No agents yet", the command `claude-manager install` with a copy button.
- Error: a generic bot with an "x" on its screen, the message, and Retry (reuse the pattern in `agent-detail.page.tsx` `Failure`).
- Read-only mode: the existing `ReadOnlyBadge`; the kebab is hidden.
- Disabled agent: the card at 70 % opacity with a greyscale avatar (`filter: grayscale(1)`) and the badge "Off". The text keeps full contrast.

### 3.3 Phone (< 640 px)

One column. The card becomes a row: 64 px avatar on the left, nickname, role and status on the right, tagline under it, and the kebab with a 44 px hit target. The header strip stacks. No horizontal scroll.

## 4. Agent detail and editor (`#/agents/<name>`)

### 4.1 Hero

- 160 px avatar (96 on phones) on a tinted disc.
- `h1`: nickname, then the role in monospace ("Cody · coder"). Screen readers hear "Cody, coder".
- Tagline, then a tone line in small muted text ("Character: focused, tidy, test-minded").
- Chips: status, ownership, model (tier → resolved model id), effort (if D2 ships), main agent.
- Actions on the right (Edit, Disable, Delete for custom agents); on phones they wrap under the hero at full width.

### 4.2 Sections (one page with anchor nav, no hidden tabs, so it works with Ctrl+F)

1. **Job**: "Hand me…" (three `goodFor` bullets) and "Don't hand me…" with a link to the right teammate ("design questions → Archie"). Data comes from `roles.persona.ts`.
2. **Prompt**: the existing `PromptPanel`, upgraded:
   - An outline of the `##` headings as jump links above the text.
   - The shared "Working rules" and "Report" block is collapsed by default, labelled "Shared by all workers".
   - Source badge (Default / Edited by you / From file) and Copy (existing).
   - Word count and a rough token estimate (words × 1.3), with the hint "300–900 words works best for workers".
3. **Model and tools**: the existing `ModelPanel` and `ToolsPanel`; tools grouped as Read · Edit · Run · Web · Agents, with a plain-word line ("Can read and run commands, can't edit files").
4. **Permissions**: the existing `PermissionsPanel`.
5. **Usage and files**: the existing `UsagePanel`, `UsedByPanel` and `FilesPanel`.

Keep today's 2-column desktop grid (`lg:grid-cols-[minmax(0,1fr)_360px]`): Prompt on the left, the rest on the right. On phones the order is Job → Prompt → Model and tools → the rest.

### 4.3 Owner overrides and newer defaults

The owner's prompt override must survive upgrades (see `agents.tasks.md` risks), but the owner should know when a better default ships.
- When an override is saved, store `basedOn: <sha256 of the default prompt at that time>` in `roleOverrides.<name>` (`src/config/config.roles.ts`).
- If `basedOn` is set and differs from the current default's hash → an info banner on the detail page: "A newer default prompt is available." Actions: **Compare** (unified diff with the existing `src/web/lib/line.diff.ts`), **Use new default** (clears the prompt override; uses the existing reset path in `agent.form.reset.tsx`), **Keep mine** (sets `basedOn` to the new hash).
- Older overrides without `basedOn` show only "Edited by you · View default", with no nagging.

### 4.4 Editor (`agent.form*.tsx`)

- Description field hint: "What it does · when to use it · when not to (who instead)". Counter against the existing 1,000-character limit.
- Prompt field: monospace, word count, token estimate, and an "Insert shared rules placeholder" hint is not needed (presets append it automatically; custom roles opt in with D4).
- Live persona preview is out of scope (YAGNI).

## 5. Other surfaces (no code change beyond the avatar)

Sessions, managers terminal list, worker rows, policy decisions, home cards and the command palette all use `AgentAvatar` and get the new faces automatically. Check them in QA (`agents.tasks.md` §QA) for clipping at 20 px.
