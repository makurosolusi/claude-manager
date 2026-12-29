# A lighter browser, and one command to check a page (T-2252)

**His words (29 Dec 2026):** "perbaiki browser karena boros dan lambar , terkadang browser aku gunakan untuk qc ui dan ux jadi butuh yang
sehemat mungkin dan secepat mungkin".

**Goal:** an agent checks how a page looks and behaves in one call, in a few seconds and for a few hundred tokens, and a browser that
only waits costs next to nothing. The user does nothing for it: no setting, no download, no new word to learn.

**What was found:** [measured on this machine](../research/browser-measured-t2252.md),
[lighter engines](../research/browser-light-t2252.md), [cheap UI checks](../research/browser-qc-t2252.md). In short: no other engine
can judge looks; Chrome itself loses a fifth to a third of its memory with settings alone; and most of the waiting is not Chrome but
the number of commands (each one starts our program and costs the agent a turn).

## Step 1: Chrome without what nobody uses

In `buildLaunchArgs` (`src/browser/browser.launch.ts`), only for a browser without a window:

- `--disable-extensions`, `--disable-component-extensions-with-background-pages`
- `--disable-features=Translate,SpareRendererForSitePerProcess`. Chrome obeys only the last `--disable-features`; agent-browser sends
  `Translate`, so ours repeats it. One constant, so a later feature is added to the same list.

Tried and left out (numbers in the measurements), so nobody adds them again:

- `--enable-low-end-device-mode`: a page may then hold 259 MB instead of 4 GB of script data and is told the machine has 2 GB. A heavy
  page crashes, and a page that adapts to weak machines shows something else than people see.
- `--js-flags=--optimize-for-size`: about 57 MB less after a round of checks, but scripts run about a fifth slower.
- `--renderer-process-limit`: one hanging page stops the others, for a gain of 15 MB. `--in-process-gpu`: costs processor time.

A window the owner opens (`browser login`) keeps everything: it is his.

## Step 2: `claude-manager browser qc`

`claude-manager browser qc [<url>] [--session id] [--sizes phone,tablet,desktop] [--theme light|dark|both] [--no-picture] [--json]`

One call, one `batch` to agent-browser. With an address and no session it uses the caller's browser that already shows that address,
else one of its own that it closes again (changed 29 Dec: it took over the browser another helper was using); without an address it
checks the page that is open. When several browsers are open and none is named, every command refuses and names them. It answers in
text first:

```
http://localhost:3000/settings · Settings · 3 sizes, light and dark · 2.6 s
1. phone, light and dark: the page scrolls sideways, 412 px on a 390 px screen: "Save Cancel Rese…" (div.toolbar)
2. all, dark: hard to read, contrast 2.9 where 4.5 is needed: "Last saved 3 minutes ago" (span.hint), further down the page (and 4 more like it)
3. phone: too small to tap, 18x18 where 24x24 is needed: "Close" (button)
Fine: no cut text, nothing covered, every control has a name, no broken pictures, no errors in the console.
Picture of all six (1,540 tokens): /…/shots/b-1-2026-…-sheet.jpg
```

**What it looks at**, for each size and theme:

| Check | Rule | Not a finding |
|---|---|---|
| sideways | the document is wider than the screen by more than 1 px; names the outermost element that sticks out | a box that scrolls by itself (`overflow-x: auto`) |
| cut text | text wider or taller than its box, `overflow` hidden or clip, and no ellipsis | an ellipsis or line clamp (only counted) |
| covered | the middle of a visible control or line of text on the first screen belongs to another element, tried after scrolling it into view | its own child or label; a sticky header over what scrolls under it |
| too small to tap | at phone size: a control under 24x24 CSS px with no free space around it (WCAG 2.5.8) | a link inside a sentence |
| hard to read | contrast from agent-browser's own `a11y` (axe-core) | axe's "cannot tell": counted, not listed |
| no name | a control or picture without a name (axe `button-name`, `link-name`, `label`, `image-alt`) | |
| broken | a picture that did not load; an error in the console; a failed request of the page's own origin | blocked ads |

- Findings are grouped: the same element at several sizes or themes is one line; more than three elements of one kind become
  "(and n more like it)". At most 12 lines; the rest only as a number. `--json` has all of them.
- **Theme.** `set media` first. A page that keeps its own theme mark (`data-theme`, `data-mantine-color-scheme`, class `dark`) and
  does not follow gets that mark set for the check and put back afterwards. A page that shows no difference at all: one line says so and only
  one theme is checked.
- **Waiting.** After each change of size or theme: fonts loaded and two frames drawn, at most 1 s. No fixed sleep.
- **A phone is a phone** (added 29 Dec). A narrow window of a computer gets the computer's page from many sites (Kompas, for one), so
  its faults were not those of a phone. When the narrow view shows a fault of layout and an address was given, that address is opened
  once more in a tab of its own as a Pixel 9 (screen, touch, name of the browser), and that tab replaces the narrow view. The browser
  tool's own `set device` is not used: it leaks to every later tab of the session. Known limit: a site whose computer page looks
  right when narrow is not opened as a phone, so a fault only its phone page has is missed.
- **Afterwards** the page has its size, theme, scroll place and focus back, also when a step failed.
- **The picture** is one sheet: a row for each theme, the sizes side by side, scaled so that the whole sheet costs at most about
  1,600 tokens (`ceil(w/28) * ceil(h/28)`); each picture is the first screen. `--no-picture` leaves it out. The full-size pictures are
  kept beside it for a closer look, and the text says how to open one. Each has the note `browser shot` leaves, so `proof_share` finds it.
- Rules of the browser stay as they are: the owner's control, his dashboard, the audit and the live view. `qc` counts as a
  command that changes the page while it runs (it changes size and theme), so it waits while he has control.

**Agents learn it** where they read about the browser: `docs/browser.md`, `claude-manager guide browser`, the features block, and the
roles that judge pages (tester, critic's manager, coder): "Check a page: `claude-manager browser qc <url>`, then open the sheet only to
judge looks."

## Step 3: later, only by numbers

- A second page of the same agent and profile as a tab of the browser it has, instead of a second Chrome (half the memory).
- Two pages side by side before and after a change (`diff screenshot`).
- States: hover, keyboard focus, long text.
- `chrome-headless-shell`: a separate 106 MB program for half a second and up to half the memory. Not without telling him first, and
  not while its idle processor use and its fonts are unproven.

## Pieces

| # | What | Who | Owns |
|---|---|---|---|
| 1 | Step 1 | coder | `src/browser/browser.launch.ts`, `test/browser.launch.test.ts` |
| 2 | Step 2, the command | coder | new `src/browser/browser.qc.ts`, `browser.qc.page.ts` (runs in the page), `browser.qc.sheet.ts`, `src/commands/browser.command.qc.ts`, their tests, one line in `browser.command.ts` |
| 3 | Words for agents and people | writer, then me | `docs/browser.md`, guide, features block, role prompts, `changes/` |
| 4 | Proof on three real pages of ours in light and dark, and a page made with every fault | tester | `test/browser.qc.*.test.ts` |

## Done when

- One page idle: 20 % less memory than today, the same picture. Idle processor at most half.
- Six views checked in one call in under 5 s on this Mac, on our own dashboard page too.
- A page made with each fault once: every one is found, and a clean page gives none.
- Text answer under 400 tokens for a page with five findings; the sheet at most 1,600.

## To settle by trying

1. Low-end mode and size-optimised scripts. **Done 29 Dec: pages look the same, but both are left out: the first makes heavy pages
   crash, the second makes scripts slower.**
2. A PDF still opens with extensions off. **Done 29 Dec: it does.**
3. `eval` in a `batch` waits for a promise: the first thing the coder of piece 2 tries.
