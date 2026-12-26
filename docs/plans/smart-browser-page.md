# The Browser page as a smart page (T-1656)

Owner, 2026-12-26, with a screenshot of `#/browser`: UI, UX, detailing, placement, flow, layout, order and components are below industry and production standard; not attractive, interactive, intuitive, imaginative or informative; passive. It must follow the smart-app principle with smart features. Same words as for the Machine page (`smart-machine-page.md`): both pages share one look and the same parts.

## What is wrong today

1. With nothing open, half the screen is a dashed box that says "nothing here", and **New browser** is there twice.
2. The page forgets what it knows: 429 recorded sessions, nearly all with pictures, are behind a tab. The first thing you see says nothing about them.
3. Sixteen profiles in one flat list, all saying "Never logged in". No last use, by whom, for what, how big. Test leftovers look the same as the one that matters. The page never says which are leftovers (about 3.5 GB in all on the owner's Mac).
4. **Delete** is as loud as **Log in**, sixteen times, and can't be undone.
5. Opening a page takes a dialog with a profile select, though the common wish is "open this address".
6. "Log in" as the main action of every row is wrong for most: opening is.

## The page, top to bottom

One column to 64rem; from there the Start bar and Live stay full width and **Pick up where it stopped** / **Profiles** follow. Order = what a person asks: *is something going on? can I open what I need? what was happening before? what should I tidy?*

```
Browser                                                             [Live] [History]
No browser is open · Parrot used one 6 h ago · room for 3 at once

┌ Search or type an address ………………………………………  default ▾   [ Open ] ┐
└ local app :5895 · google.com · example.com          (recent + most used, one click fills AND opens)

LIVE (only when something is open)            ← today's cards, unchanged

WORTH DOING (only when there is something)
  ▣ 8 profiles look like leftovers · 780 MB   not used for 3 days, no login recorded     [Move to Trash] ⋯
  ▲ Parrot's last browser stopped on an error  "Timed out on local app :5895/login"   [See what happened] ⋯

PICK UP WHERE IT STOPPED                                             All history →
 [picture]  [picture]  [picture]  [picture]     page name · who · 6 h ago · Completed
                                                hover/focus: [Open again]  click: its steps in History

PROFILES 16                                                     [search when > 8]
  default        Used 6 h ago by Parrot · 189 sessions · 932 MB                      [Open] ⋯
  qc-isolated    Used 6 h ago by Owl · 172 sessions · 759 MB                         [Open] ⋯
  ▸ 8 look like leftovers · 780 MB
```

### Header line (`browserVerdict`)
First that applies: an agent needs you ("Parrot needs you: a CAPTCHA…", warning, button **Take over**) · n open ("2 browsers open · Parrot and Owl are working") · none open ("No browser is open · Parrot used one 6 h ago"). Then, muted, "room for N at once" from the server's `cap` minus open ones ("no room for another: close one first" at 0). Never the number of profiles: it helps nobody.

### Start bar
- One field (`startPageOf` rules: address or Google search), a profile menu, **Open**. Enter opens. It replaces the header's New browser button and the empty box. The field is always there, also with browsers open.
- The profile menu lists profiles by last use with their state line, then **New profile…** (asks the name inline). Default pick: `defaultProfile`. In use → says so: "in use by Parrot: opens a copy".
- Below it up to 5 one-click places: the owner's recent start pages, then the most used places of the history (a local app that no longer answers is still shown; opening it is harmless). A click opens at once.
- While opening: the button spins and says **Opening…**; the stage opens by itself. A refusal shows under the field, with the way out as a button where there is one (cap full → **Close the one idle longest** only for the owner's own browsers; else the reason).
- "Log in to a profile" stays as the dialog (from a row's menu), as today.

### Worth doing
Uses `SmartRow` + `CardActions` like the Machine page. At most 3, only when true:
- **leftovers**: ≥ 1 profile that `isLeftover`. Primary **Move to Trash** acts at once (it can be undone), toast "Moved 8 profiles to the Trash · 780 MB" with **Undo**. The list opens on the row so he can see which, and untick one.
- **failed**: the newest session of the last 24 h ended Failed and no later one of the same driver went well. **See what happened** → that session in History.
- **login**: a session of the last 24 h ended while the page needed the owner (login wall) and the profile has no login: **Log in** → the login dialog for that profile. Only if the data says so; else left out.
"Not now" hides a row for 24 h (localStorage, same helper as Machine).

`isLeftover(p, now)`: not `default`, not in use, no recorded login, never used by the owner himself (`ownerUsed`: he may have logged in there without it being recorded), no note, `lastUsedAt ?? createdAt` older than 3 days, and not the app's own video profile (`VIDEO_PROFILE`; the Workspace's video panel keeps its logins there: its row says "Used by the video panel" and has no Move to Trash). Otherwise never judged by name.

### Pick up where it stopped
Up to 4 cards (8 from "Show more"): newest sessions of distinct place + profile that have a picture. Picture = the last thumbnail, lazy loaded, fixed 16:10 box, soft fallback icon when it fails. **Open again** opens the last page on the same profile as the owner's browser. History keeps host + path only, so no query comes back; fine. Hidden when there is no history. In privacy mode pictures are not shown (whatever History does today applies).

### Profiles
Rows, not a table: name, one state line, one main button **Open**, and `⋯`: Log in, Site permissions, Edit note, Show its history, Move to Trash. State line parts, in order, joined by " · ", each only when known: in use by X / Used 6 h ago by Parrot / Not used yet; Logged in 3 d ago (never "Never logged in": absence says nothing useful); N sessions; size. The note, when there is one, under the name.
Order: in use, then by last use. Leftovers fold into one row at the end ("8 look like leftovers · 780 MB"), open on click. Search from 9 profiles up, by name and note.
Move to Trash on one row acts at once with Undo; refused with the reason while in use (menu item disabled with the reason as its second line).

### History tab
Stays as it is, plus: `#/browser?tab=history&open=<session id>` and `&profile=<name>` work as links, and the tab is in the address so Back works.

## Rules
- Every colour, spacing, row and menu from what the app has; nothing new that Machine or My requests already solves. Icons + words, never colour alone.
- 44 px targets on a phone; at 320 px nothing scrolls sideways; the Start bar stacks (field, then profile + Open).
- Keyboard: field focused with `/`; cards and rows reachable by Tab; menus as `ui/menu`.
- `aria-live=polite` only on the toast. Reduced motion respected.
- English and Indonesian through `words()`. Plain words: no session ids, no 127.0.0.1 (use `placeLabel`).
- States for each part: loading (skeleton of the same shape), empty, error with Retry, read-only (paired device: no open/trash buttons), stale (reconnecting).

## Contracts

```ts
// src/browser/browser.profiles.ts
interface ProfileInfo { …; bytes: number | null /* null = not measured yet */ }
// GET /api/browser/profiles → { profiles: ProfileView[] }
interface ProfileView extends ProfileInfo {
  sessions: number;                         // recorded in history
  lastBy: { by: string | null; agent: string } | null;   // who drove its newest session; by = manager id as HistorySession.by
}
// GET /api/browser/recent?limit=8 → { recent: RecentPage[]; places: { target: string; count: number }[] }
interface RecentPage { session: string; profile: string; target: string; at: number; by?: string; agent: string; outcome: HistoryOutcome; thumb: string /* file name under the history thumbs route */ }
// POST /api/browser/profiles/trash { names: string[] } → { batch: string; moved: string[]; bytes: number; skipped: { name: string; reason: string }[] }
// POST /api/browser/profiles/restore { batch: string } → { restored: string[] }
// PATCH-like: POST /api/browser/profiles/:name/note { note: string } → { profile: ProfileInfo }
```
- Trash = the Machine page's trash (7 days, restorable there too). Reuse `trash.store.ts` (root `cm`); the profile's metadata travels inside its folder in a small file that `listProfiles` reads back when the store has no entry. Site permissions are not kept: after a restore a site asks again.
- `DELETE /api/browser/profiles/:name` and `claude-manager browser profiles rm` go through the same trash, so no way of deleting is final at once.
- Sizes: measured in the background at most every 6 h with the existing `walkSize`, never while a request waits.
- History summaries: do not re-read 429 ledgers on each poll; cache per folder by the ledger's mtime.
- All owner-only like today's routes: agents are refused for every write; no page query, cookie or typed text is ever read or returned. Cookies are never opened.

## Work

| # | What | Owns |
|---|---|---|
| 1 | Data: sizes, usage per profile, recent pages, trash + restore, note | `src/browser/browser.profiles.ts`, new `browser.profiles.trash.ts`, `browser.profiles.size.ts`, `src/browser/browser.history.ts` (cache, recent), `src/server/browser.api.ts`, new `src/server/browser.profiles.api.ts`, `src/commands/browser.command.profiles.ts`, trash item label in `src/server/machine.types.ts`/`trash.*`, tests |
| 2 | Judgement (pure): verdict, isLeftover, advice, profile line, places | `src/web/lib/browser.judge.ts`, words, test |
| 3 | Screens: header line, Start bar, Worth doing, Pick up, Profiles, links | `src/web/pages/browser.page.tsx`, new `browser.start.tsx`, `browser.recent.cards.tsx`, `browser.profiles.tsx`, `browser.advice.tsx`, tests |
| 4 | Review, a look at 1440/1024/390/320 px, light and dark, both languages, every state; `docs/browser.md`, `docs/dashboard.md`, `changes/` | |

3 starts after the Machine head is done, so its suggestion parts are shared, not copied.

## Done when
1. With nothing open, the first screen lets you open a page with one field and shows what was going on.
2. One **Open**/**New browser** action, never two of the same on one screen.
3. Leftover profiles go in one click and come back in one click, with files and metadata intact (test).
4. No profile with a recorded login, a note, in use, named `default` or the video panel's own is ever suggested (test).
5. The profiles answer comes within 100 ms with 430 recorded sessions after the first read (measured).
6. Looked at in all sizes and states with pictures.
