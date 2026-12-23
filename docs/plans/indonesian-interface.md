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
- **Never translated:** product, model and file names, code, commands, logs, and anything he, managers or friends wrote. Also chat, manager, model, token, prompt, file, folder, terminal, browser, commit, branch, push, diff, worktree, plugin, skill, hook.
- **Style:** short and neutral, no "Bapak". Use "Anda" only when needed, as Telegram does (`telegram.lang.ts:63`).
- **Numbers (`format.ts`):** `1.234`, `$4,10`, `14:30`, `23 Des`, `5 mnt lalu`. Tokens keep K/M/B, because Indonesian "M" means miliar.
- **Screen readers:** `aria-label` is translated too, and `<html lang>` follows. Untranslated pages get `lang="en"` on `<main>` until wave 5.
- **Labels used as code:** give these a `data-` hook first: `notes.body.tsx:50`, `workspace.dock.contacts.tsx:37`, `workspace.projects.find.tsx:12`, `workspace.recents.parts.tsx:25`, `subtitle.scroll.ts:34`, `companion.focus.ts:23`.

**30 words:** Needs you/Waiting on you = Menunggu Anda · Working now = Sedang berjalan · Working = Bekerja · helper = pembantu · task = tugas · project = proyek · request = permintaan · Overview = Ringkasan · Schedule = Jadwal · reminder = pengingat · note = catatan · memory = ingatan · Settings = Pengaturan · Search = Cari · Send = Kirim · Stop = Hentikan · Undo = Batalkan · Cancel = Tidak jadi · Save = Simpan · Delete = Hapus · Archive = Arsipkan · Allow = Izinkan · Deny = Tolak · Done = Selesai · Failed = Gagal · Paused = Dijeda · Retry = Coba lagi · Later = Nanti · Cost = Biaya · Don't ask = Tanpa bertanya

## 4. Host and server texts
- Add optional `say?: { code, facts }` to `NeedItem` and `facts?` to `Warning`. The page falls back to the text when the host is older.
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

**Rollback:** make `langOf` return `en`.
