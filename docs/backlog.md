# Backlog (frozen until an owner order)

Owner order 2026-12-16: the release is what is merged; everything below waits for an explicit order.
Sizes: XS ≈ 10 min · S ≈ 1 h · M ≈ half a day.

- **Task size label + resource governor** (S): cap concurrent workers by free RAM/load, warn when a task passes 2× its size or edits files outside its brief. First item after the release (owner order).
- **UI polish phases B–C** (M): fixes from the Phase A audit (branch `feature/ui-polish`, `docs/ui-audit/2026-12-16-ui-polish.md`). Polish, not needed for the release.
- **Feedback console waves 2–3** (M): owner console views beyond the W1 inbox already merged. Not needed for the release.
- **TCC layers A and B** (M): done on branch `fix/tcc-permanent`. No grant needed by default (layer A); install and update sign with a per-machine local identity through a one-shot gui-session agent, so grants survive updates (layer B). Limit: with nobody logged in to the desktop (no gui session) an update signs ad hoc, and that update loses grants.
- **fs.safe T4–T7** (M): phase 1 (helper process, folder picker, cwd checks, guard test) merged 11741784. Left: the deduplicated timeout alert, the doctor TCC-prompt check plus Telegram mention, the "later" guard entries (`resolveRoot`/`rootById`, transcript readers, `host.sleep`, `shells.progress`), git/board probes; a missing absolute cwd at the cap is checked only after the slot.
- **Browser API test leak** (S): `test/browser.api.test.ts` "409 busy profile" and "DELETE … 409 while a session holds it" fail when run in one `bun test` with the other browser tests (fails on clean main dbf0b92c too; passes alone). Some browser test leaves a session/profile-busy state behind.
- **Nodes two-way dashboard view** (S): show manager threads in the web UI; the CLI/tool path already works.
- **Task mirror bug** (S): tasks on the Tasks page do not always mirror worker status. Annoying, not blocking.
- **Forced restart keeps children** (S): a forced restart of a frozen host kills all managers and workers because the handoff needs the old host to write it. Rare now that the freeze is fixed.
- **Tests clean their temp dirs** (S): old test runs left ~13k `cm-*` dirs (≈4.4 GB) in /tmp; tests should remove what they create.
- **Telegram status fast lane** (S): the host answers plain status questions ("berapa persen", "status") in seconds from live data (tasks done/total, running workers, last node reports, queue) without waiting for a manager turn. Laptop manager recommends yes.
- **Persisted Telegram outbox** (S): a reply still in flight is lost when a frozen host is killed (the 12:56 incident); keep pending replies on disk and send them after the restart.
- **Bug event template** (XS): the silence watchdog's 10-min alert goes to the host log as `bug:`; add a `bug` kind to the event log so it shows in the dashboard.
- **Finished in-process workers** (S): a worker shown "stalled" while its manager process is alive is not reconciled (workers carry no pid); detect the end from the subagent transcript. Also show the ended state on the board's shell rows (`board.host.ts:133`).
- **`test --changed` misses behaviour-level dependents** (S): 3.23.1 CI failed on tests that depend on changed behaviour (the identity line before the first turn, the handoff menu) without importing the changed file. Add a small map of shared behaviours to test files, or a transitive-import depth of 2 under the cap.
- **Dead mode-switch dialog** (XS): `MODE_SWITCH_BODY` and the `kind === "mode"` dialog (`managers.dialogs.tsx:47`) are unused since the handoff menu.
- **Bun realpath parity drift** (XS): Bun 1.4.5 changed `realpathSync` details; consider a CI job on the pinned Bun version so a local older Bun cannot hide it.
