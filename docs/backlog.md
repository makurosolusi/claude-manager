# Backlog

Owner order 2026-12-17: "kerjakan semua Backlog hingga selesai". Work through the open items in order, one worker at a time.
Sizes: XS ≈ 10 min · S ≈ 1 h · M ≈ half a day.

## Open
1. **Browser API test leak** (S): `test/browser.api.test.ts` "409 busy profile" and "DELETE … 409 while a session holds it" fail when run in one `bun test` with the other browser tests (passes alone). Some browser test leaves a session/profile-busy state behind.
2. **Tests clean their temp dirs** (S): test runs leave `cm-*` dirs in /tmp (7,155 on office on 2026-12-17); tests should remove what they create.
3. **fs.safe T4–T7** (M): phase 1 merged 11741784. Left: the deduplicated timeout alert, the doctor TCC-prompt check plus Telegram mention, the "later" guard entries (`resolveRoot`/`rootById`, transcript readers, `host.sleep`, `shells.progress`), git/board probes; a missing absolute cwd at the cap is checked only after the slot.

## Done (shipped by 3.24.1)
- Task size label + resource governor; UI polish phases B–C; feedback console waves 2–3; TCC layers A and B.
- Nodes two-way dashboard view; task mirror bug; forced restart keeps children; Telegram status fast lane; persisted Telegram outbox.
- Bug event kind; finished in-process workers; `test --changed` behaviour map and depth 2; dead mode-switch dialog removed.
- Bun parity: CI installs the Bun pinned in package.json (`bun-version-file`), so a local older Bun cannot hide a drift.
