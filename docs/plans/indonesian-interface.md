# The dashboard in Indonesian (F11, C4)

Task T-1053. Design by the architect, 2026-12-23, checked against the code by the manager. The owner ordered everything in `IMPROVE/`; its README proposed "Indonesian, following the managers' language".

## Decided by the manager while the owner slept (he may change both)

1. The interface follows `ownerLanguage` ("Managers write to me in"); no new setting.
2. Neutral words on screen, "Anda" only when needed, never "Bapak": other people use the app too.
3. **Nothing changes on screen until wave 1 is whole.** `langOf` answers `en` until every task of wave 1 is merged and looked at; one line switches it on. So nobody sees a half-translated page.
4. The guard comes first: `RISKY_NAME` in `src/web/lib/drive.guard.ts` knows English names only. No button gets an Indonesian name before the guard knows it.

## 1. What exists
| Where | Matches |
|---|---|
| Quoted strings in components / lib / pages | 3,490 / 1,988 / 227 (about 350 are key or tool names) |
| JSX text | 2,129 |
| Glued templates | 1,315 |
| Plural spots (`plural(`, `=== 1 ?`) | 330 |
| `src/server` messages (broad pattern) | 777 in 154 files |
| Other titles and reasons outside web | 213 in 90 files |

Wave 1 is about 2,000 of these. Health warnings already carry a `code` (`src/host/health.ts:14`); "Needs you" titles are plain English (`src/needs/needs.build.ts:75-137`).

## 2. Approach
| Option | Verdict |
|---|---|
| Own table | **Pick.** A missing key fails `tsc`. Plurals and word order are plain functions. Both languages ship in the bundle. |
| [Lingui](https://lingui.dev/introduction) | About 2 kB runtime, but needs a Babel/SWC step plus extract and compile. Its page does not mention Bun. |
| Build time | Two bundles, and a switch needs a reload. |

```ts
// src/lang/lang.ts (new, no React, no config import)
type Same<T> = T extends string ? string
  : T extends (...a: infer A) => infer R ? (...a: A) => R
  : { readonly [K in keyof T]: Same<T[K]> };
words(en: T, id: NoInfer<Same<T>>): (lang?: Lang) => Same<T>
langOf(ownerLanguage): Lang
```

**Redraw:** only `App` subscribes (`useLang()`), and its redraw reaches the whole tree without losing drafts. Exceptions:
- Five `memo` files call `useLang()` themselves: `workspace.message`, `people.bubble`, `recording.text`, `project.card`, `project.tree.row`.
- A `useMemo` that holds words lists the language as a dependency.
- Constants built at load become tables.
- The notes editor is a separate bundle, so it gets the language as an option.

## 3. Rules
- **Never translated:** product, model and file names, code, commands, logs, and anything he, managers or friends wrote. Also the English words of section 10.
- **Style:** short and neutral, no "Bapak". Use "Anda" only when needed, as Telegram does (`telegram.lang.ts:63`).
- **Numbers (`format.ts`):** `1.234`, `$4,10`, `14:30`, `23 Des`, `5 mnt lalu`. Tokens keep K/M/B, because Indonesian "M" means miliar.
- **Screen readers:** `aria-label` is translated too, and `<html lang>` follows. Untranslated pages get `lang="en"` on `<main>` until wave 5.
- **Labels used as code:** give these a `data-` hook first: `notes.body.tsx:50`, `workspace.dock.contacts.tsx:37`, `workspace.projects.find.tsx:12`, `workspace.recents.parts.tsx:25`, `subtitle.scroll.ts:34`, `companion.focus.ts:23`.

**30 words:** Needs you/Waiting on you = Menunggu Anda · Working now = Sedang berjalan · Working = Bekerja · task = tugas · project = proyek · request = permintaan · Overview = Ringkasan · Schedule = Jadwal · reminder = pengingat · note = catatan · memory = ingatan · Settings = Pengaturan · Search = Cari · Send = Kirim · Stop = Hentikan · Undo = Batalkan · Cancel = Tidak jadi · Save = Simpan · Delete = Hapus · Archive = Arsipkan · Allow = Izinkan · Deny = Tolak · Done = Selesai · Failed = Gagal · Paused = Dijeda · Retry = Coba lagi · Later = Nanti · Cost = Biaya · Don't ask = Tanpa bertanya

## 4. Host and server texts
- `NeedItem` has `say?: { code, facts }` and `Warning` has `facts?` beside its `code`; the English text stays as it was. The words for each code are in `src/web/lib/host.say.ts`: draw with `sayOf(item)` and `sayWarning(warning)`, which show the sent text for an unknown code or an older host. `test/host.say.test.ts` fails for a code without words. Facts are masked wherever the text is; a code never changes its facts.
- Why a chat, a turn or a task stopped: `crashWords`, `cutWords` and `taskWhy` in `host.words.ts` read the stored English phrase. The record needs no new field.
- Not drawn with them yet: `needs.row`, `needs.list`, `managers.host.health`, `managers.reason.ts` (the managers list), the Overview. Still without facts, on the Managers page only: the notices about the daily guide, the voice, a job, a browser and the models.
- Server errors: translate by the existing `code` (`api.write.ts:7`). Without one, show an Indonesian sentence with the English under details.
- Stored texts: no migration. Known host phrases map as `host.words.ts` does now; the rest stay as written.

## 5. Switching
`/api/meta` gains `lang`; every visible tab already polls it. Saving the setting calls `refreshMeta()`, so there is no reload. `localStorage` `cm-lang` sets the first paint.

## 6. Search
Index both labels whatever the language, and keep `palette.words.ts` as synonyms. Indonesian setting labels go in `settings.registry.id.ts` (new), keyed by id; a test requires every id.

## 7. Tests
- `test/web.lang.test.ts` (new) uses `shownStrings`, moved from `web.words.test.ts` to `test/shown.strings.ts`. It fails on a shown string outside `words()`, only in files on a `DONE` list. It misses single lower-case words.
- The same test walks all tables: no empty text, no banned twin, and a risky English name must have a risky Indonesian one.
- Tests default to `en`, so the roughly 2,078 English assertions in 269 web test files should hold.
- Each task runs `bun test test/web.lang.test.ts test/web.words.test.ts` plus its components' tests, then `bunx tsc --noEmit`.

## 8. Waves

**Wave 1 is on (2026-12-23):** `INTERFACE_INDONESIAN = true`.

**Wave 1, workspace.** Task 0 goes first, alone. A-D and H can then run together; E-G start once the two current workers have merged.

| Task | Owns (components and same-named lib files) | Matches |
|---|---|---|
| 0 Base | `src/lang/lang.ts`, `lib/lang.use.ts` (new); `dashboard.types.ts`, `dashboard.meta.ts`, `app.tsx`, `index.html`, `format.ts`, `settings.generic.tsx`, `drive.guard.ts`, `telegram.lang.ts`, `picture.marks*.ts`, `workspace.words.ts`, label hooks, tests, `docs/configuration.md` | small |
| A Left column | `workspace.{rail,projects,chats,recents,archived,cleanup,chat.menu,central,board,sidebar}*` | ~240 |
| B Message box, replies | `workspace.{composer,chips,attach,mention,slash,suggest,queue,reply,message,fate,activity,delegation,silent,side.question,speaker,plan,answer,ask,feedback,toast,starters,next,reopen,turn,send}*` | ~160 |
| C Frame | every other `workspace.*` | ~205 |
| D Right panel | `workspace.{panel,tree,editor,changes,preview,browser,terminal,monaco,files,fs}*` | ~210 |
| E Overview | `workspace.dock.*`, `workspace.now.hints.ts` | ~185 |
| F Lists and chat | `needs.*`, `tasks.*`, `workspace.active.tsx`, `workspace.chat.tsx` | ~150+ |
| G Shared (finishes C4) | `answer.*`, `approval.*`, `chat.*`, `request.*`, `turn.*`, `activity.*`, `manager.chat.*`, `manager.session.*`, `presence.*`; split in two | ~440 |
| H Host | `src/needs/*`, `src/host/health*.ts` | ~40 |

- **Wave 2:** Settings, search, menu.
- **Wave 3:** notes, reminders, schedule, voice, inbox.
- **Wave 4:** all other pages.
- **Wave 5:** server errors by code, remaining Telegram texts, remove the `lang="en"` wrapper.

**English for good:** command line, logs, docs, release notes, Monaco's own menus, manager prompts.

**Risks:**
- Indonesian text is often longer: check 390 px and the narrow column.
- Pages are mixed until wave 4.
- Managers still name buttons in English; search finds both.

**Rollback:** make `langOf` return `en` (`INTERFACE_INDONESIAN = false` in `src/lang/lang.ts`).

## 9. How to translate a component

The example is `src/web/components/workspace.recents.parts.tsx` (the bar under picked chats, and the rename box).

1. **Collect.** Read the file for every string a person sees or hears: JSX text, `aria-label`, `title`, `placeholder`, templates, and the texts it takes from its `lib` file.
2. **One table per file**, above the component, with both languages side by side:

   ```tsx
   import { words } from "../../lang/lang.ts";

   const SAY = words(
     { region: "Selected chats", selected: (n: number) => `${n} selected`, del: "Delete for good", cancel: "Cancel" },
     { region: "Chat terpilih", selected: (n) => `${fmtInt(n)} dipilih`, del: "Hapus selamanya", cancel: "Tidak jadi" },
   );
   ```

   A whole sentence is one entry. Anything with a number or a name in it is a function, so each language has its own word order and plural. Keep the English as it was.
3. **Call it while drawing:** `const t = SAY();` inside the component, then `{t.del}`. Never at load: a constant such as `const TIP = SAY().tip` keeps the old language. A constant that holds words becomes a table; a `useMemo` that holds words lists `useLang()` as a dependency.
4. **Words** come from `src/web/lib/workspace.words.ts`: `say` and `id.say`. "Undo" is Batalkan, "Cancel" is Tidak jadi. The words that stay English are at the top of that file.
5. **Numbers, money, times and ages** go through `src/web/lib/format.ts`. Do not call `toLocaleString` or `plural()` for an Indonesian text.
6. **Risky buttons.** An English name the guard stops needs an Indonesian one it stops too (`RISKY_NAME` in `drive.guard.ts`, `RISKY_RE` in `browser.gate.ts`); the test names the ones that do not. Pick another word first; else make the pattern stricter, never looser.
7. **Never find an element by its shown name.** Give it a `data-` attribute.
8. **A `memo` component** that shows words or numbers calls `useLang()` itself. Nothing else subscribes: the redraw of `App` reaches the rest.
9. **Add the file to `DONE`** in `test/web.lang.test.ts`. A string outside a table then fails the test. It does not see a single lower-case word: check those by eye.
10. **Check:** `bun test test/web.lang.test.ts test/web.words.test.ts` and the component's tests, then `bunx tsc --noEmit`. English tests stay as they are.
11. **Look at it** before the switch: on a copy, `localStorage.setItem("cm-lang-preview", "id")` in the browser and reload once (`removeItem` ends it). Look at 390 px and at the narrow column.

In a test: `setCurrentLang("id")`, and `setCurrentLang("en")` in `afterEach`, or call the table as `SAY("id")`. The host never sets a language: it stays English there.

Still outside `format.ts`, each with its own `toLocale…` or `Intl` call: `git grep -nE "toLocale|Intl\." src/web`. The task that owns the file moves them.

## 10. English words that stay English (T-1506)

The owner, 2026-12-25: common English terms stay English in the Indonesian interface; "galat" confused him more than "error". The rule is to use the word people really say. Sentences, verbs and everyday words stay Indonesian ("Simpan", "Hapus", "Batalkan", "Cari", "Salin").

Already English: chat, manager, model, token, prompt, file, folder, terminal, browser, commit, branch, push, diff, worktree, plugin, skill, hook, widget, tab, menu.

| Say | Not |
|---|---|
| error | galat |
| file | berkas |
| download, di-download, men-download, hasil download | unduh, diunduh, mengunduh, unduhan |
| upload, di-upload, meng-upload | unggah, diunggah, mengunggah, unggahan |
| board | papan |
| clipboard, keyboard | papan klip, papan ketik |
| list | daftar |
| grid | kisi, "Kotak" as the name of a view |
| timeline | garis waktu, linimasa |
| link | tautan |
| backup | cadangan, salinan cadangan |
| dashboard | dasbor |
| preview | pratinjau, "Lihat" as the name of the preview |
| helper | pembantu |
| tool, tools | alat, perkakas |
| workspace | ruang kerja |
| inbox | kotak masuk |
| screenshot | tangkapan layar |
| shortcut | pintasan |
| sidebar, address bar | bilah samping, bilah alamat |
| password | sandi, kata sandi |
| online, offline | daring, luring |
| branch | cabang |
| Market | Pasar |
| browser | peramban |

- **How it reads:** a prefix is joined with a hyphen ("File gagal di-upload"), an ending is written on ("link-nya" becomes "link itu" or is left out). One English word needs no plural. Re-read the whole sentence; do not only swap the word.
- **Stay Indonesian:** jendela, perangkat, halaman, tombol, kotak pesan, pengingat, catatan, jadwal, tugas, proyek, permintaan, ingatan, muat ulang, salin, tempel.
- **Words he may type** (search synonyms in `palette.words.ts`, patterns that read his messages, `RISKY_NAME`, `RISKY_RE`) keep the Indonesian words beside the English ones.
- **The guard:** `src/web/lib/workspace.words.ts` lists the words of the right column as banned on the Indonesian side, and `test/web.lang.test.ts` walks every table, so a new text with one of them fails.
- **Menu and tab names are English** (owner, 2026-12-25, Q-45: "Ya, menu dan tab Inggris, kalimat Indonesia"). A *name* is what he clicks to go somewhere: sidebar groups and items, page tabs, view switches (Board, List, Timeline, Grid), Settings sections, page titles and breadcrumbs. They read the same in both languages: Workspace, Tasks, My requests, Inbox, Team, Schedule, Knowledge, Activity, Usage, Devices, Settings, Overview, Reminders, Notes, Memory, Market ...
  - A sentence that points at such a place uses its name: "Buka Settings", "Lihat di Tasks". The thing itself stays Indonesian in a sentence: "3 tugas selesai", "pengingat ini", "catatan baru".
  - A card title that is also a menu or tab name uses that name (Reminders, Notes, Tasks). Any other card title says what is in it and stays Indonesian ("Sedang berjalan", "Menunggu Anda").
  - Buttons, states and filters are not names: "Simpan", "Selesai", "Dijeda", "Semua" stay Indonesian.
  - The quick search still finds every place by its old Indonesian name (Tugas, Tim, Jadwal, Pengaturan, Ruang kerja, Pasar ...).
  - The guard lets the names through as written (with a capital), and still bans the lower-case English twin ("task", "reminder") inside an Indonesian sentence.
