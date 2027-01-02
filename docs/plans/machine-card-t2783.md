# A Machine card beside the chat (T-2783)

## What he asked

> "pada widget card tambahkan penggunaan mesin seperti cpu dan ram agar mudah dan cepat terpantaunya jadi bisa tahu mengapa pekerja sedikit yang
> berkejad, mengapa lambat dan informsi lainnya yang penting" (2 Jan 2027)

So the card answers, in this order and without a click: how busy are processor and memory, why do only so many helpers run, what makes it slow.

## What is true today

- The Machine page calls the 5-minute **load average** divided by the cores "busy". Measured here at the same moments: real use 41–46 %, the page's number
  72–74 %. Load counts jobs that wait, on macOS also ones that wait for something else than the processor. As a share of use it is wrong, so a card with
  the right number would contradict the page.
- How many helpers fit is decided by `workerCap` in `src/policy/worker.governor.ts`: at most 4, one per 400 MB free, and for the processor the larger of
  cores × 1.5 − load (1 minute) and the helpers that run plus the cores that are really idle. Load alone held helpers back while half the processor was
  free (2 January: load 9 to 12, real use 45 %). The card must not work this out a second time: it asks the same functions. Accepted: helpers started in
  one message are each judged on the same idle cores, so up to 4 may pass together.
- `GET /api/machine/apps` runs `top`, about a second of processor time per look. A card that is always on screen must not call it.

## One number for "busy"

`SystemView` gets `cpuPct?: number | null`: the real use of all cores together, from the difference of two `os.cpus()` readings (0.02 ms each, no process).
New file `src/machine/cpu.share.ts`:

- It remembers the last reading. A reading 1–90 s old is the start of the span. Younger than 1 s: the last answer again. Older than 90 s, or none: read,
  wait 300 ms, read again.
- No difference in ticks (or a negative one, after sleep) → `null`. Whole number 0–100.

Used by: the card; the Machine page's processor figure and bar (`cpuGauge`: `cpuPct`, else the load as today); the 24 h history (`loadPct` stores `cpuPct`, else
the load as today). The **level** (Quiet, Busy, Very busy) follows the real use when read: from 80 % busy, from 95 % with a long queue very busy; unread, the queue decides. Windows has no queue: its real use counts (never "very busy"), and the card's helper limit off macOS uses the governor's own memory readings.

## The read: `GET /api/machine/now?chat=<manager id>`

`src/server/machine.now.ts`, an open read like `/api/machine/system`, `no-store`. Type `MachineNow` in `machine.types.ts`:

```ts
interface MachineNow {
  system: SystemView;
  /** What one manager may run at once, by the governor's own rule, and what sets it. */
  helpers: { fit: number; most: number; limit: "most" | "memory" | "memory-short" | "processor"; here: number; elsewhere: number;
    /** The last launch of this chat that was held, while it is recent (HOLD_EPISODE_GAP_MS); else null. */
    held: { at: string; by: "memory" | "processor" } | null };
  /** Who uses the most, hardest first, at most 3 each; null in privacy mode or when processes can't be read. */
  top: { cpu: { who: Who; pct: number }[]; memory: { who: Who }[] } | null;
}
type Who = { group: "managers" | "self" | "sessions" } | { mac: MacPart } | { name: string };
```

- `limit` comes from a new `capLimit(m)` beside `memoryBound` in the governor: `memoryShort` → "memory-short"; cap = `WORKERS_MAX` → "most"; `memoryBound` →
  "memory"; else "processor". `holdReason` keeps its words.
- The `MachineLoad` is made from `getSystem()` (available bytes, pressure, `load[0]`, cores). Memory unreadable (`null`): count it as plenty, as nothing may be
  blamed on an unread number.
- `here` = `runningWorkers(chat, now).length`; `elsewhere` = the same summed over the other `*.running.json` files of that folder. A chat id that is not
  `[A-Za-z0-9_-]{1,100}` or is absent: `here: 0`, all in `elsewhere`, `held: null`. An unreadable file counts as none and never breaks the answer.
- `top`: one `ps` of all users' processes (`listPsRows({ uid: null })`), cached 15 s, joined with the classes the existing scanner gives by pid. A process
  below a manager belongs to "managers" (its tests and builds). Groups as on the page (`groupProcs`): managers, self (dashboard, host), sessions. Anything else is
  named by its outermost `….app` folder, else by the program's file name; never by its arguments or path. A process that is ending, shown by `ps` as "(name)", is named without the brackets. `pct` = share of the whole processor (`ps` counts one core
  as 100, so divide by the cores), whole numbers, under 1 left out. `memory` ranks by resident memory and gives names only: the page's sizes are measured
  another way and two different sizes would confuse.

- Known parts of macOS (`src/machine/mac.parts.ts`, system folders only) are added up per part and named in plain words ("screen sharing", not `replayd`).

## The card (`src/web/components/workspace.dock.machine.tsx`)

Id `machine`, title "Machine" / "Mesin", icon `Cpu`, right after `connection` everywhere the connection is registered: a block, watched (`still`), never absent.
Polls every 5 s while it is shown and the page is visible (`useDockRead`), kept under `card:machine`, rule "never" in `view.tab.allow.ts`.

```
Mesin                                      (folded: CPU 42% · RAM 68%; "CPU" in both languages, so it is not cut off)
CPU                      RAM
42%  Santai              68%  Lega
▇▇▇▇▁▁▁▁▁                ▇▇▇▇▇▇▁▁▁
8 inti                   2,5 GB kosong dari 8,0 GB

Helper   1 berjalan, paling banyak 4 saat ini
Mesin tidak menahan helper lain: manager belum memulainya.

Mesin tidak sedang lambat. Kalau jawaban terasa lama, penyebabnya bukan mesin ini.
CPU semenit terakhir: claude-manager 9% · Safari 6% · WindowServer 4%

diperbarui baru saja                        Halaman Mesin →
```

Numbers and levels come from `gauges()` (machine.judge.ts), so card and page never disagree; colours by level (good plain, warn warning, bad danger).

Folded, the line is the two numbers only, because it has 137 px; the word of a gauge that is warn or bad is in its tooltip ("CPU 97% Sibuk · RAM 86% Menipis";
an unread processor use has none) and the card warns (`warn`), unless the read failed. The list of who uses the most is an average, unlike the big CPU figure, so its label is "CPU over the last minute" / "CPU semenit terakhir".

The folded Working now card next to it never counts free team members: who works or waits, else "Not checked yet", else "Nobody" / "Tidak ada". The count of
free members is in the open card only.

**Helpers**, first line `<here> running, at most <fit> right now`; with helpers in other chats ` · <n> in other chats`. Second line, the first that is true:

| When | English | Indonesian |
|---|---|---|
| limit memory-short | Only one at a time: memory is almost used up. | Hanya satu sekaligus: RAM hampir habis. |
| limit memory | Free memory is what limits it. | Yang membatasi: RAM yang kosong. |
| limit processor, idle cores ≥ 1 | The processor is what limits it: <idle> of <cores> cores are free. | Yang membatasi: prosesor, <idle> dari <cores> inti kosong. |
| limit processor, none idle | The processor is what limits it: almost no core is free. | Yang membatasi: prosesor, hampir tidak ada inti yang kosong. |
| limit processor, use unknown | The processor is what limits it: much work is waiting for it. | Yang membatasi: prosesor, banyak pekerjaan mengantre. |
| here ≥ most | That is this app's own limit, not the machine's. | Itu batas tetap aplikasi ini, bukan karena mesin. |
| else | The machine holds none back: the manager has not started more. | Mesin tidak menahan helper lain: manager belum memulainya. |

With `held`, one more line: "A helper was held back at 07:40" / "Satu helper ditahan pukul 07:40", then the cause only when the line above does not name it
already (" because memory was short" / " karena RAM kurang", " because the processor was too busy" / " karena prosesor terlalu sibuk"), then, with `here` > 0,
"; the manager waits for one to finish" / "; manager menunggu satu selesai dulu", then ".".

**Slow**, every true cause on its own line, worst first, in the tone of its level:

| When | English | Indonesian |
|---|---|---|
| `cpuPct` ≥ 90 or the processor's level is bad | The processor is at its limit; <who> uses the most. | Prosesor penuh; <siapa> paling banyak memakainya. |
| memory level warn or bad | Memory is almost full, so the Mac uses the disk instead: that is slow. | RAM hampir penuh, jadi sebagian memakai disk: itu lambat. |
| disk level warn or bad | The disk is almost full: <left> free. | Disk hampir penuh: kosong <sisa>. |
| none | The machine is not slow now. If an answer takes long, this machine is not why. | Mesin tidak sedang lambat. Kalau jawaban terasa lama, penyebabnya bukan mesin ini. |

"Mac" only on darwin, else "the computer" / "komputer". The memory sentence ends with " <who> uses the most." / " <siapa> paling banyak memakainya." when known (there a part of macOS or a group starts with a capital; a program, iCloud and claude-manager keep their spelling). No culprit known: leave its half out. A reading that is unknown says "—" and blames nothing.
While a read fails: the shared `StaleNote`, the old numbers stay in the muted colour and the "slow" part is left out (old numbers raise no alarm).

The large layer shows the same body plus the two 24 h lines (processor, memory) the Machine page has (`historyLine`, `MachineSpark`, `/api/machine/history` every 5 min).

## Not in this step

The governor keeps its rule. The measurement above says load overstates use by about 30 points on macOS, so helpers may be held too early; changing that needs its own
trial of how this 8 GB machine behaves with a fuller processor.
