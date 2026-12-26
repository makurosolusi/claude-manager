# The Machine page as a smart page (T-1647)

The owner's words (2026-12-26), about a full screenshot of `#/machine`: "menurutku dari ui, ux, detailing, penempatan, dan flow, tata letak, urutan, component, belum sesuai standar industri dan belum sesuai standar produksi, kurang atraktif, interaktif dan kurang intuitif serta kurang imajinatif dan informatif malah cendrung pasif dan harus sesuai dengan prinsip app cerdas dengan fitur yang cerdas."

Follows `smart-request-cards.md` (same words, same answer: judge, say one thing, offer one action) and `docs/ux.md`. Existing safety rules for stopping, closing and cleaning up stay exactly as they are.

## What is wrong today

- No judgement. "Load 2.60 / 2.19 / 2.12" and "2.9 GB available" leave the reader to decide whether that is good.
- It lists what he can't act on: 14 of the 15 apps shown are locked parts of macOS, each repeating that it is protected.
- Disk areas stand in the order the code scans them. Most are 0 B, and "Clean up" is offered on 0 B and 64 B.
- The disk numbers were 22 days old. Nothing rescans by itself; a scan takes under a second.
- Developer text in the first view: pids, paths, a temp path, `bun pm cache rm`, English names on an Indonesian page.
- Pictures are a list of "image.png" in chats called `<command-name>/compact</command-name>`, without a picture.
- What the app already does by itself (the daily tidy-up) is shown nowhere.
- One column, 9,600 px high, on a wide screen.

## The page answers four questions, in this order

1. **Is it fine?** The head: a verdict and three live gauges.
2. **What is worth doing?** Suggestions with the gain and one button. Gone when there is nothing.
3. **What uses the memory?** One bar, then who.
4. **What uses the disk?** One bar, then what, then the pictures.

```
wide (container ≥ 64rem)
┌───────────────────────────────────────────────────────────────┐
│ ✓ Plenty of room                              [ Tidy up · 340 MB ] │
│   Room for 4 helpers at once. Nothing needs you.               │
│ ┌ Memory ───────┐ ┌ Processor ────┐ ┌ Disk ─────────┐          │
│ │ Plenty        │ │ Quiet         │ │ Plenty        │          │
│ │ 2.8 of 8 GB free│ │ 32 % busy     │ │ 77 of 228 GB  │          │
│ │ ▁▂▂▅▇▃▂ 24 h  │ │ ▁▁▃▂▁ 24 h    │ │ ▇▇▇▆▆ 24 h     │          │
│ └───────────────┘ └───────────────┘ └───────────────┘          │
│ Tidied by itself yesterday 14:20: 3 old backups                │
├───────────────────────────────────────────────────────────────┤
│ Worth doing · 2                                                │
│ ▍Chrome, unused for 3 h       frees 1.2 GB · 2 more helpers fit [Close] ⋯│
│ ▍2 leftovers of a chat that ended    frees 310 MB        [Stop] ⋯│
├──────────────────────────────┬────────────────────────────────┤
│ Memory                       │ Disk                           │
│ ▇▇▇▇▅▅▅▃▃▃▒▒▒░░░░ (bar)      │ ▇▇▇▅▅▂ (bar)                   │
│ ● Managers and helpers 1.1 GB│ ● Pictures in chats 120 MB  ⋯  │
│ ● Your apps             90 MB│ ● Plugins           106 MB     │
│ ● macOS                1.0 GB│ ● Chat history        8 MB  ⋯  │
│ ▸ All processes              │ ▸ 14 small parts · 1.9 MB      │
├──────────────────────────────┴────────────────────────────────┤
│ Biggest pictures   [▣][▣][▣][▣][▣][▣] →      By project ▸      │
└───────────────────────────────────────────────────────────────┘
phone: the same blocks in the same order, one column; the three gauges stay side by side as compact tiles (word + figure).
```

### Head: the verdict

The worst of the three gauges decides the tone. One line says the state, the next what it means for him.

| State | When | Line 1 / Line 2 |
|---|---|---|
| good | no gauge warns | Plenty of room / Room for N helpers at once. Nothing needs you. |
| good, with advice | as above, advice exists | Plenty of room / Room for N helpers at once. N things are worth doing. |
| memory tight | pressure warning, or available < 15 % | Memory is getting tight / *top advice*, else "New helpers wait until there is room." |
| memory full | pressure critical, or available < 7 % | Memory is almost full / the same |
| busy | 5-minute load per core ≥ 1.0 (warning), ≥ 2.0 (danger) | The processor is very busy / *Who* uses most of it. |
| disk | used ≥ 85 % / 95 % | The disk is filling up / almost full: X GB left |
| unknown | a reading is missing | "Could not read the memory", never a made-up number |

`N` = `AppsView.cap`, the total number of helpers this computer can run at once (not how many more fit); when apps can't be read (Linux, Windows), the helper sentence is left out. Main button only when there is something to do: the tidy-up below, else the first suggestion's action.

**Gauges.** Each is a button: word in its tone with icon, the figure, a meter, a small line of the last 24 h with its fullest moment ("Fullest 03:10, 91 %"). Pointing at or arrowing along the line reads out time and value. Pressing it scrolls to its section; Processor opens "Working hardest now" (top three processes, in plain names) under the tiles. Disk says how much changed in 24 h when that is 1 GB or more ("−3.2 GB since yesterday"). With less than an hour of samples the line is left out, not faked.

**What it did by itself.** One muted line from the last daily tidy-up that did something, within 7 days. Nothing when there is none.

### Worth doing

At most five, biggest gain first, but a problem gauge puts its own remedy first. Each row is the smart row: name, gain, one sentence why, one main button, the rest under "⋯".

| Suggestion | When | Main | ⋯ |
|---|---|---|---|
| Leftovers of ended work | killable leftovers exist | Stop (existing confirm and re-check) | See them |
| App nobody uses | server `suggest` | Close (existing dialog; Force quit only after an ignored quit) | Show it |
| Tidy up | the junk areas below hold ≥ 20 MB, or the disk warns and they hold ≥ 1 MB | Tidy up | What goes |
| Deleted pictures | ≥ 50 MB, or the disk warns | Delete for good (existing confirm) | |
| Empty the Trash | the disk warns and the trash holds ≥ 50 MB, browser profiles not counted | Empty (existing confirm); browser profiles stay | |

**Tidy up** is one press for what only machines wrote: shell snapshots, debug logs, legacy folders, paste cache, session metadata, old plugin versions, forgotten backup copies, crashed writes. It runs preview and run per area and then shows "Moved 340 MB to the Trash · Undo"; Undo restores those batches. It says the truth about space: "The space is free in 7 days, or now with Empty Trash." **Never part of it, and never suggested:** chat history, file history (his undo of edits), plans. Those stay in the Disk list with the existing dialog and age choice. Nothing here ever runs without his press; the daily tidy-up keeps to its own files as today.

A row that is dismissed ("Not now" in ⋯) stays away for 24 h on this device; a dismissed row is still in its section below.

### Memory

One bar over the whole RAM: managers and helpers, claude-manager, your Claude sessions, your apps, macOS and the rest, free. The part that suggestions could free is striped. The legend under it is the list: each line a button that opens who is in it.

- Managers and helpers: open from the start; each manager with face, call name, project and its total (its processes added up).
- Your apps: only what isn't protected, biggest first; Close and Show as today. "No apps open" when none.
- macOS and other programs: one line, "37 parts · 1.0 GB", closed. Opened: names and sizes, one sentence at the top why they can't be closed, no lock per row.
- **All processes**: a fold holding today's process table (pid, CPU, memory, uptime, sorting, Stop). Pids appear only here.

App and process numbers come from two measurements, so the bar is labelled "about", shares are capped at what is really used, and the remainder goes to "macOS and other programs".

### Disk

One bar over the volume: Claude and claude-manager, everything else, free; a second volume gets its own bar. Under it the parts, biggest first, in plain words with a one-line meaning ("Plugins: the tools you installed"). Parts under 1 MB go into one closed line "14 small parts · 1.9 MB".

- "Clean up…" only where the server says something can go (`reclaimBytes ≥ 1 MB`), with the amount: "8 MB old". It sits under ⋯ with "Copy path" and "What is this".
- Path, file count and per-project table: in the opened row. The hint about other tools' caches and the temp path leave the page.
- "Checked 2 min ago", with a small refresh icon. The server rescans by itself when a scan is older than 6 h and somebody looks.
- Pictures in chats is one of the parts; its row jumps to the strip.
- Trash: a line inside Disk, only when it holds something: "Trash · 340 MB, gone in 6 days  [Restore] ⋯". More than one batch opens to a list.

### Pictures

A strip of the biggest twelve as real thumbnails (`/api/attachments/<sha>?size=thumb`), size on each, chat name and "Open in chat" on press; "Show more" extends it. Deleted and unshown totals are one muted sentence with "Delete older than…". By project is a fold. Chat names are the names the rest of the app shows; markup such as `<command-name>` never reaches the page.

## States

Every block handles loading (skeleton of its own shape, no jump), failure (what, why, Try again; the other blocks go on), empty, read-only (no buttons, one line why), privacy mode (its sentence instead of names), an unsupported system (the block is left out with one line, never a row of dashes), and busy (only the pressed button shows it). Reduced motion: no moving meters. Polling pauses in a hidden tab as today. Keyboard reaches everything; 44 px touch targets; tone always with icon or word; no horizontal scrolling at 320 px. All text through `words(en, id)`, short and by hand for both languages.

## Contracts

Server (`src/server/machine.types.ts`), all additive:

```ts
/** One 5-minute bucket: the worst moment in it. */
export interface LoadPoint { at: number; memUsedPct: number | null; loadPct: number | null; diskFreeBytes: number | null }
/** GET /api/machine/history. */
export interface MachineHistory { points: LoadPoint[] /* oldest first, ≤ 288 */; tidied: { at: string; text: string } | null }
/** UsageRow gains: what its clean-up would move now; null = not known or no clean-up. */
reclaimBytes: number | null; reclaimCount: number | null;
```

- The host's existing 1-minute timer also samples load (`src/machine/load.history.ts`): keeps 24 h in 5-minute buckets in `machine/load-history.json`, atomic write, corrupt file = start again, gaps stay gaps. Cost: one memory reading a minute.
- `usageJob.view()` starts a rescan when the last scan is older than 6 h, at most once per 10 min after a failure.
- `reclaimBytes` uses the same selection as the preview (never a second rule), inside the scan's time budget.

Web, pure and tested without a browser (`src/web/lib/machine.judge.ts`):

```ts
export type Level = "good" | "warn" | "bad" | "unknown";
export interface Gauge { id: "memory" | "cpu" | "disk"; level: Level; word: string; figure: string; pct: number | null }
export interface Verdict { level: Level; title: string; line: string }
export type AdviceId = "leftovers" | `app:${string}` | "tidy" | "deleted-pictures" | "empty-trash";
export interface Advice { id: AdviceId; tone: ToneKey; name: string; why: string; gainBytes: number; gainText: string; action: string;
  app?: AppRow; procs?: ProcRow[]; items?: CleanupId[] }
export interface Share { id: "managers" | "self" | "sessions" | "apps" | "system" | "free"; label: string; bytes: number; pct: number }
export interface DiskPart { id: string; name: string; about: string; bytes: number; rows: UsageRow[]; reclaimBytes: number; cleanup: CleanupId | null }
export interface MachineFacts { sys: SystemView | null; procs: ProcRow[] | null; apps: AppsView | null; usage: UsageView | null; trash: TrashView | null; pictures: StorageSummary | null }
export function gauges(f: MachineFacts): Gauge[];
export function verdict(f: MachineFacts, advice: readonly Advice[]): Verdict;
export function adviceOf(f: MachineFacts, dismissed: ReadonlySet<string>): Advice[];
export function memoryShares(f: MachineFacts): { shares: Share[]; reclaimBytes: number } | null;
export function diskParts(u: UsageView, pictures: StorageSummary | null): { big: DiskPart[]; small: DiskPart[]; smallBytes: number };
/** Cleanup ids one press may tidy: only what machines wrote. */
export const TIDY_ITEMS: readonly CleanupId[];
```

## Work

| Part | Owns |
|---|---|
| 1 Data | `src/machine/load.history.ts` (new), `usage.job.ts`, `cleanup.service.ts`, `src/host/host.timers.ts`, `src/server/machine.*.ts`, chat names in `src/attachments/storage.*`, their tests |
| 2 Judgement | `src/web/lib/machine.judge.ts`, `machine.smart.words.ts` (new), tests |
| 3 Head, suggestions, page | `src/web/components/machine.head.tsx`, `machine.advice.tsx`, `machine.spark.tsx` (new), `src/web/pages/machine.page.tsx`, `src/web/lib/machine.tidy.ts` (new) |
| 4 Memory | `src/web/components/machine.memory.tsx`, `machine.share.bar.tsx` (new), `machine.apps.tsx`, `machine.processes.tsx` |
| 5 Disk and pictures | `src/web/components/machine.disk.tsx`, `machine.pictures.tsx` (new); removes `machine.usage.tsx`, `machine.trash.tsx`, `storage.panel.tsx`/`storage.lists.tsx` once nothing uses them |
| 6 Docs | `docs/dashboard.md` › The Machine page, `changes/` fragment |

1 and 2 first and side by side, then 3, 4 and 5 side by side, then review and a look on a copy.

## Done when

1. On this computer the first screen (1440 × 900) says whether it is fine, how many helpers fit, and what is worth doing, without scrolling.
2. No pid, path, 0 B row, locked row per system part or English name (Indonesian) in the first view; no clean-up button without something to clean.
3. The page is under a third of its old height with everything closed.
4. Every suggestion's button does what it says; Tidy up can be undone; the server's refusals are unchanged (their tests untouched).
5. Disk numbers are never older than 6 h for somebody who looks.
6. Pictures looked at: 1440, 1024, 390 and 320 px, light and dark, both languages, and each of good, warning, danger, empty, read-only, privacy and failed.
