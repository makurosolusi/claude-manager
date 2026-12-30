# Big update dialog and going back to the previous version (T-2416)

The owner's words (30 Dec 2026): when the app opens and finds an update, show a big dialog over the whole screen that pushes the user to update; find a way to roll back when the newest update is broken or does not fit the device; work must not be disturbed, so the method itself must be smart.

Sources: `docs/research/update-dialog-rollback-2026-12.md`.

## What the user gets

- Opening the dashboard with a new version out: one big dialog over the whole page. What is new, one main button **Update now**, a small **Later**. Later comes back at the next opening.
- An update that does not work on this computer goes back by itself, and that version is not offered here again. The next higher one is.
- An update that works but does not suit him: **Go back to 3.35.0** in Settings > About, or `claude-manager update --back`. One click, about as long as an update.
- User's part: one click. Nothing to back up, nothing to remember.

## What exists and stays

The detached helper (`src/update/update.helper.ts`): download, checksum, swap, engine restart, wait for the dashboard, else roll back. Downloads ahead (`update.prepared.ts`), automatic update for a supervised dashboard after 24 h when nothing is busy (`dashboard.update.tick.ts`), the marker `run/auto-update.json` with `failed` versions, which 3.35.0 already honours.

## Rules

1. **One lasting copy.** `src/install/previous.binary.ts` keeps the program that was live before an upgrade: `bin/previous/claude-manager[.exe]` and `bin/previous.json` `{version, sha256, keptAt, data}`. It is made in `promoteBinary`, the one place every way of installing goes through (Update button, terminal `update`, `install`, both install scripts), and only when the new version is higher than the live one. Same version (a rebuild) or a lower one leaves it alone. Source of the copy: `<live>.prev` when the swap already happened in place, else the live file before it is replaced. No file to copy: the version is still recorded, and going back downloads that release. `<live>.prev` keeps its present job (safety copy during one run) and is still deleted at the end; 3.35.0's helper deletes it too, which is why the lasting copy has its own place. Keeping it never fails an update: a failure is logged and the version alone is recorded.
2. **Data.** Every database refuses to open when its number (`user_version`) is newer than the program knows; new columns are added without raising it, so one version back always opens today. `data` records those numbers before the new version touches the files. Going back compares: a number that rose since → going back is refused with a plain reason, before anything changes. A test pins the numbers of the last release (data 8 or as read, tasks 2, nodes 3, telegram, history, people) and fails with "raising this number needs a copy of the file taken before the change, see docs/plans/update-dialog-rollback-t2416.md" so that nobody ships a raise without a snapshot (`VACUUM INTO`). No snapshot code now: no number rises.
3. **Going back** (`src/update/update.back.ts`, run by the same detached helper and shown through the same `run/update-run.json`, with `kind: "back"`): refuse in sleep mode, from source or app-managed as an update does → data check → kept copy valid (sha256 and `--version`)? else download that release with its checksum → current program to `<live>.prev` → put the old one live → its own `update --finish` → wait until it is healthy → done. Not healthy: the newer one is put back and the user is told so. The version he left goes into the marker's `failed` before the restart, so neither 3.35.0's automatic update nor this one takes it again; `left: string[]` beside it says why.
4. **Healthy means more than "something answers".** `GET /api/health`: `{ok, version, checks: [{id: "engine" | "data" | "page", ok, why?}]}`. engine = the host answers and is of this version; data = the task and usage databases open and the chat list can be read; page = the page's HTML and the script it names are served, not empty. Loopback only, no names, no paths, no content. The helper asks it before the swap and after: everything that worked before must work again within the wait; what was already broken before does not count against the new version. Asking has three results: a health; "no such route" (404, or an answer that is not JSON: an older version; 401: bound to a network address, where the gate answers first), accepted because it answers; and no usable answer (refused, timed out, 5xx, 403), which is never healthy, so the helper asks again. Only time the computer was awake counts towards the wait. When the other version was put back and no dashboard answers, the helper starts the service once.
5. **A version that keeps crashing goes back by itself.** The dashboard writes when it starts, when it has run steadily for 2 minutes and when it stops on purpose. The fourth start within 10 minutes that follows a run which neither got steady nor stopped on purpose, with a version that went live less than 24 hours ago and an earlier one recorded → start going back, once. Only under a service. An install, update or service stop or restart is "on purpose", and marked so before the supervisor is asked. The start is recorded before the config is read; a config that cannot be read is a failed start and may go back too, on the default address. Sleep mode does not stop this run, and the one try counts only once the run has started. The dashboard that starts it holds still: it opens no database and serves nothing, so no start of the supervisor's limit is used up, and leaves with 75 at "ready". When the run ends any other way, the helper dies, or 10 minutes pass, it starts normally.
6. **Not offered again.** `GET /api/update` gets `offer: boolean` = newer, installable here and not held back. `heldBack: {version, why: "failed" | "left"} | null`. Settings > About says it in one sentence with **Update anyway** (`POST /api/update/run {again: true}`), which takes the version out of both lists.
7. **Terminal `update`** gets the same safety: a failed go-live, or a supervised dashboard that does not get healthy, puts the old one back and says so.
8. Who may: as `/api/update/run` today. This computer or the owner's own tunnel; agents and paired phones are refused.

## The contract between server and page

```ts
// GET /api/update
interface ReleaseNote { kind: "new" | "improved" | "fixed"; title: string; text: string }
interface UpdateAnswer extends UpdateView {
  install: { ok: boolean; why?: string };
  prepared?: PreparedView | null;
  /** The one rule: newer, may be installed here, and not held back. Only this shows the dialog and the chip. */
  offer: boolean;
  heldBack: { version: string; why: "failed" | "left" } | null;
  /** The version this computer can go back to (always lower than `current`); `ready` = its file is here, no download. */
  previous: { version: string; ready: boolean } | null;
  /** The bold titles of the release text, new first, at most 6; [] when it has none. Plain text, never HTML. */
  notes: ReleaseNote[];
}
// POST /api/update/run   {} | { again: true } | { to: "previous" }
// UpdateRunState gets kind?: "update" | "back" (missing = "update")
```

## The dialog

Built like the update dialogs people know (a full-page sheet with the version, what is new, one filled button), in the app's own dialog style.

- **When:** at opening, and when the user comes back to a tab that was out of sight for 6 hours or more, if `offer`. "Later" (also Esc) keeps it away until the next opening; a reload within 30 minutes is the same opening (`localStorage` `cm.update.later` `{version, at}`).
- **Never over his work:** not while text stands in a message box, a field has the focus, a conversation, dictation or recording runs, another dialog is open, or the first questions of a new user show. It waits and shows as soon as that is over and nothing was typed for 10 seconds.
- **Nothing he can do → no dialog:** `install.ok` false, a phone, a read-only page. The small chip stays as it is.
- **Content:** "Version 3.36.0 is here" · "You have 3.35.0" · up to 6 notes (title, one line of text), "Everything that is new" opens the release page · "Your chats keep running. If it does not work on this computer, it goes back to 3.35.0 by itself." · when terminals are open, the present sentence about them · **Update now** · Later.
- **While it runs** the same dialog shows the steps (`UpdateProgress`); **Keep working** closes it, the chip in the status bar goes on showing it.
- **After it:** the page reloads by itself; a short notice "Updated to 3.36.0" with **What's new** and **Go back**.
- **It did not work:** same dialog, plain: "3.36.0 did not work on this computer. You are back on 3.35.0 and nothing was lost. It is not offered here again; the next version will be." The technical reason under "Details". Button: **Continue**.
- **Settings > About:** "Previous version: 3.35.0" with **Go back**; asks once: "Go back to 3.35.0? Your chats and settings stay. 3.36.0 is not offered here again." After going back: the held-back sentence with **Update anyway**.
- Keyboard: focus starts on Update now, stays inside, Esc = Later; screen readers get a labelled dialog. 360 px wide: buttons at the bottom, notes scroll. Indonesian and English.

## Tracks

| | owns | after |
|---|---|---|
| U1 keep, go back, held back | `src/install/{live,previous}.binary.ts`, `src/update/**`, `src/server/update*.ts`, `src/commands/update.command.ts`, their tests | – |
| U2 health, crash guard, notes, terminal update | same folders, `src/server/health.api.ts`, `src/commands/dashboard*.ts` | U1 |
| P dialog and Settings | `src/web/**` update files, a new `update.dialog.tsx`, their tests | contract above |

Proof: unit tests with fakes; then a real run in a temporary home with a local release server: 1.0.0 → 1.0.1 works, 1.0.2 starts but has a broken page, 1.0.3 crashes, going back, "Update anyway". Then pictures of every state, dark, phone and computer.

Not now: withdrawing a bad release for everybody (GitHub's "latest" can be pointed at the older one by hand; devices already on it use going back), staged rollout.
