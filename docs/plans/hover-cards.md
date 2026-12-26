# Hover cards in the chat (T-1853)

`lib/` and `components/` mean `src/web/lib/` and `src/web/components/`. Written from reading the code.

**Goal:** pointing at something that opens shows a small card saying what it is, as search engines and editors do.
**Constraints:** clicks and taps unchanged, no setup, small first load, nothing leaks because a cursor passed over a link.

One host mounted once in the chat listens for hover and focus and shows one card. Chat rows do not re-render. No new dependency.

## Decision: when a card may read a web page (2026-12-26)

The design proposed reading pages only behind a setting that is off, because a link planted in a page (`https://evil/?d=secret`) would leak on hover alone. That leaves cards without the quote the owner asked for. Decided instead:

- **A page is read by default only when its address was already looked up in this same chat**: it is, character for character (fragment aside), a WebSearch result or a WebFetch input in the session's or its helpers' transcripts. The model cannot smuggle data into such an address by writing a link in prose.
- Every other link gets the plain card (site and address), and nothing is contacted.
- `linkPreviews` (default true, `ownerOnly`) turns all page reading off. Section 2 rules apply to every read.

## 1. What gets a card

| Target (today) | Card | No card when |
|---|---|---|
| Web link: `<a>` `components/claude.md.preview.tsx:36`, `ChatLink` `components/chat.link.tsx:41` | icon, site, title, two-line quote if known, address | the text is already the address and no title is known |
| Sources chip (new) | one row per link: icon, site, title, quote | never empty: it holds 2+ links |
| File path: `ChatPath` `components/chat.path.tsx:159`, `PictureName` `:139` | folder, size, first lines or picture (`PathPreview`, `components/chat.preview.tsx:113`) | not found, a folder, or its preview is already in the message |
| Request name: `TopicOpen` `components/topic.tag.tsx:50` | state, age, sentence (`cardLines`, `lib/request.card.ts:41`) | no live card, or nothing beyond the state already shown |
| Helper chip: `components/chat.notice.tsx:62-68` | task, status, time (`WorkerView`, `src/host/workers.types.ts:10`) | worker unknown |

Later: manager names, commits, a "pages read" row per answer.

## 2. Web link data

**What we hold.** The browser lacks it: live results are cut at 2048 characters (`src/host/chat.events.map.ts:14`) and dropped on reload (`src/managers/transcript.read.ts:264-268`). The server looks in the session's transcript (`findTranscript`, `transcript.read.ts:100`) and its helpers' (`src/managers/subagent.read.ts:37,56`).
- WebSearch results hold title and address only.
- WebFetch text is a model's answer about a page. Never show it as the page's words. Its input address counts as "looked up".

**Reading the page.** Only an address that passes the decision above, and:
- Only after hover intent, never on page load.
- `http`/`https`, ports 80/443, no user or password in the address, no IP-literal hosts (`parseHost` refuses them).
- Refuse token-like queries: `looksSecret` (`src/claude/secret.mask.ts:79`), keys such as `token`, `key`, `sig`, `code`, `auth`, `session`, or any value over 40 characters.
- Each hop gets its own `startProxy(["host:port"])` (`src/toolbox/toolbox.proxy.ts:73`). It refuses non-public addresses and connects to the address it checked (`:93-106`).
- Pass `proxy: { url, respectNoProxy: false }`. Bun otherwise lets `NO_PROXY` bypass an explicit proxy, and with it the guard.
- `redirect: "manual"`, at most 3 redirects, all rules rechecked each time (a redirect target need not be a looked-up address).
- No cookies, auth or referrer; generic user agent.
- 4 s total, `text/html` only, compressed answers refused, stop at 256 KB and parse what came.
- Return plain text: title (200 characters), site (80), description (300).
- Icon: same guard, 32 KB, PNG/JPEG/WEBP/ICO by magic bytes, no SVG, sent as a data URL. The browser never loads a third-party address.
- Memory cache: 200 entries, 1 day; failures 10 minutes. Any failure gives the plain card.

## 3. Sources chip

2+ neighbouring links at the end of a paragraph or list item, separated only by spaces, commas or brackets, whose labels are all a domain, address, number or "source"/"sumber". They become `Tirto.id +1`.
- Prose labels stay normal links. Copy still gives the original markdown.
- Click, tap or Enter opens the same list in `Popover` (`components/ui/popover.tsx:72`), so no link is lost.
- Not while streaming.
- Which page supports which sentence is not knowable. We do not guess.

## 4. Interaction

- Opens after 400 ms, or 100 ms when moving from an open card. Closes 200 ms after leaving; the card and the gap to it count as inside.
- `pointerType === "mouse"` only. Touch keeps today's tap.
- `:focus-visible` opens single-target cards, with `role="tooltip"` and `aria-describedby`. The chip uses Enter.
- Escape closes only the card (`takeEscape(e, false)`, `lib/escape.ts:27`).
- Closes on scroll, press, text selection, an opened menu, or a target removed or moved. None in a streaming message.
- Clicks are untouched. The native `title` is blanked while the card is open, then restored.
- `popover="manual"` in the top layer, so no layout shift. `tooltipAt` (`lib/tooltip.place.ts:36`) places, flips and clamps it. Prefer above, so the next lines stay readable.
- Width `min(20rem, 100vw - 1rem)`. Fade only under `motion-safe`.

## 5. Look

`bg-popover`, rounded, soft shadow, small arrow in the same tone, no lines; the same tokens in dark and light. Order inside a link card: icon and site on one quiet line, title (medium weight, one line), quote (two lines, muted). While the page is being read the card already shows site and title and keeps its height; it never shows a spinner alone.

## 6. First load

Hard limit in `test/web.budget.test.ts`; about 17 KB were free. Only the host, intent logic and chip load at first. Card bodies are a lazy chunk through `lazyPage(..., { quiet: true })` (`lib/lazy.page.tsx:28`), preloaded on first intent.

## 7. Work

**A. Host and cards** (after C): `lib/hover.intent.ts`, `components/hover.cards.tsx`, `components/hover.card.body.tsx` (lazy; `authedFetch`, `lookupPath`, respect `hidePaths`), mount in `components/workspace.active.body.tsx`, `data-card` and `data-card-value` in `chat.path.tsx`, `topic.tag.tsx`, `chat.notice.tsx`. Tests: `test/hover.intent.test.ts`, `test/web.hover.cards.test.tsx`: delays, moving into the card, Escape, touch ignored, one card, no empty card, `title` restored.

**B. Server**: `src/managers/link.titles.ts` (match WebSearch results by tool-use id, parse the `Links: [...]` JSON, collect WebFetch inputs; last 4 MB of the main file and of the 20 newest helper files; cache by path and size), `src/server/links.api.ts` guarded like `src/server/files.serve.api.ts:58-61` (agents refused), `src/server/link.page.ts` with the section 2 rules, the setting, `README.md`, `docs/privacy.md`. Tests: `test/link.titles.test.ts`, `test/links.api.test.ts`, `test/link.page.test.ts`: private and mixed DNS answers, redirect to a private address, `NO_PROXY=*`, token query, oversize, wrong type, timeout, SVG icon, HTML in a title, an address not looked up means zero requests, setting off means zero requests.

**C. Sources chip**: `lib/markdown.sources.ts`, `components/sources.chip.tsx`, a `sources` option in `components/claude.md.preview.tsx`, set by `components/workspace.message.tsx` when not streaming. Test: `test/markdown.sources.test.tsx`: prose labels untouched, every address kept, one link gives no chip.

## Interfaces

```ts
// GET /api/links/card?session=<id>&url=<address>[&page=0]
// page=0: answers at once from the transcript, no read. Without it the page is read when allowed, and the answer waits for it.
// Ask page=0 first to show site and title, then ask again for the quote and icon. Unknown session: 404.
interface LinkCard { url: string; site: string; title?: string; description?: string; icon?: string; from: "address" | "search" | "page" }
interface Source { label: string; href: string }
function SourceList(p: { sources: Source[]; cards?: ReadonlyMap<string, LinkCard> }): ReactNode
// data-card: "path" | "topic" | "helper" | "sources"; data-card-value: path | id | taskId | JSON Source[]
```

Web links need no attribute (`a[href^="http"]`).

## Risks and rollback

- The WebSearch result format may change: then there is no title and no page read, only the plain card.
- A proxy failure logs the host name, never the full address.
- A site sees this computer's address when its page is read; `docs/privacy.md` says so.
- Rollback: unmount the host (A), set `linkPreviews` to false (B), or drop the `sources` option (C).
