# One card for his messages: Telegram, WhatsApp and others (T-2609)

Facts and sources: docs/research/personal-messengers-2026-12.md (31 Dec 2026). This is the design; nothing is built yet. Building starts after the terminal and the voice work. Step 1 file by file: at the end.

## What he asked
"A fast Telegram or WhatsApp: for example something in the widget, so I quickly know that a message came in, answer it quickly", also for other apps, "we already have a browser we can use", and my opinion.

## Decided
1. **One card "Messages"** ("Pesan") in the Overview for all apps, not one per app. Closed: the number of unread messages. Open: the newest conversations with name, last line, time, unread count.
2. **Telegram lives whole in the card** (step 3; until then it is counted like the others): Telegram allows other clients on a personal account. Click a conversation, read the last messages, type, Enter. He links it once by scanning a QR code with his phone. Library: mtcute (MIT, works with Bun, says it needs under 50 MB).
3. **WhatsApp is counted, and answered in the real WhatsApp.** There is no official way into a personal account; linking an unofficial client can end in a ban (WhatsApp's own help page). So:
   - the card shows how many are unread, read from **the red number on the app's icon in the Dock** of a Mac where the real app runs (see "Where the number comes from");
   - a click opens the real WhatsApp in a small window of the browser he is using (on a phone: the WhatsApp app). He types there himself. Nothing is sent, clicked or read inside WhatsApp by our software.
4. **Other apps** (Slack, LINE, Teams, Mail ...) work as WhatsApp does: the number on their icon, a click opens the real app. Nothing to add by hand: a chat app that runs and shows a number appears by itself, and can be hidden.
5. **Agents do not read these messages.** For Telegram it is a rule, not only a choice: its API terms (1.5) forbid using data from it for AI. The card says so once, where an app is linked. What he copies to a manager himself is his own act.
6. The existing Telegram card (the bot that connects him to claude-manager) becomes a line in this card, so there are never two Telegram cards.

## Where the number comes from (31 Dec, second look)
1. **The Dock.** Our own helper for mouse and keyboard already lists the Dock's icons and has the permission it needs. macOS gives the text of an icon's badge there too (`AXStatusLabel`); several small Mac apps show other apps' counts this way (chime, Docky, Badgeify). It costs nothing: no page kept open, no QR code for our software, no login on our side, works for every app with a badge, and nothing but the number can be read. The app has to run on that Mac with "Badge app icon" switched on.
   `lsappinfo` gives the same without a permission, but misses WhatsApp on macOS 26: only the way back when the helper is off.
2. **From his other Mac.** He looks at the office Mac's dashboard from his laptop, and his chat apps may run on the laptop only. claude-manager runs there too and the two are linked, so each Mac tells the other its numbers (app name and number, nothing else). The highest number per app counts: the same account shows the same unread on each.
3. **A hidden page only as the last way**, for a machine without the app (Linux, Windows, or a Mac where he does not want it): one tab per app in a private browser profile, only the page's title is read. The architect's plan for it is kept below, "The hidden page". One project reports more than 1 GB for a logged-in WhatsApp page, too much for the 8 GB office Mac, so it is not built until the trial says otherwise.

Why the change: the hidden page was the first idea because we have a browser. It needs his QR code, memory all day, and its title is a guess: WhatsApp's is only described by others, and Telegram's title counts what came in since the page was left, not what is unread.

## Why not the other ways
- Unofficial WhatsApp libraries (Baileys, WAHA, whatsmeow): ban risk, look-alike packages that stole messages in 2025 and 2026.
- WhatsApp Web shown as a live picture inside the card: typing over his mobile network would lag, and the terms can be read as forbidding a picture served to a second device.
- WhatsApp Business with Meta's API: official, but no groups, a business number, and charged after 1,000 messages a month.
- Reading macOS notifications: no public way; needs access to the whole disk and only shows previews.

## What only he can do
- Register the app at Telegram once (about 2 minutes; tied to his phone number). Every later user only scans the QR code. The registration is the app's, so its owner answers for how the app behaves; the key is stored as a secret and is not put into the public repository until that is decided.
- Scan one QR code for each app.

## Try before building
1. The Dock's number read by our helper: first with an app that is here already (Messages, Mail or System Settings with a badge), then WhatsApp and Telegram while their window is closed, the app is hidden, the Dock hides itself, and the Mac is locked. Only after the last round of the mouse and keyboard work: its engine is frozen until then.
2. mtcute under Bun. Done on 1 Jan 2027 without an account: it connects from a compiled binary (+1.4 MB on disk, about 16 MB of memory); a real QR sign-in address comes in 2 s, lasts 30 s and renews itself; stopping works at once. Not possible without an account: list, history and sending, because Telegram switched the fixed codes of its test numbers off (tdlib/td issue 3083). His own link is that trial.
3. A small window opened from the card on his laptop: opens at once, comes back to the front on the second click instead of opening again.

## Order
1. Card with the numbers from the Dock of this Mac, and a click that opens the real app: the small window with WhatsApp Web or Telegram Web on a computer, the app itself on a phone.
2. The numbers of his other Mac, over the link the two already have.
3. Telegram whole in the card (needs his registration).
4. The hidden page, only if somebody needs it.

## Wrong if
- A message is sent, marked as read or opened without his click.
- The count needs something that slows the office Mac down.
- "0 unread" is shown although nobody could read the number: then the card says since when it does not know.
- A conversation's text is written to a log, a transcript or an agent's context.

## The hidden page (step 4, not built)
The architect's plan of 31 Dec, shortened:
- One headless session with a private profile `messages`, one tab per app, kept by the dashboard's server (pattern: the video session, src/server/browser.video.api.ts). It ends when no card was read for 3 days; the login stays.
- Only the title is read, pushed by the browser (`Target.targetInfoChanged`, src/server/browser.permissions.cdp.ts); no script in the page, and the raw title is never stored, logged or sent.
- WhatsApp: `(3) WhatsApp`, also with Arabic digits; a plain title is "no number since ...", never 0. Telegram: version K, because version A can put a chat's name in the title; its number is "new since you left".
- Agents: every command and API refuses the private profile, as for the video one. A program with a shell on the same account could still read the profile's files; that limit is the same for his own browser.
- Before it is built: memory with one linked WhatsApp (stop above 400 MB), whether the title tells a logout.

## Step 1, file by file (architect's plan of 31 Dec, with my choices)
Changed against "Decided" above:
- An app without a badge gets **no number** and the words "No unread badge", never "0": the badge may be switched off or the account signed out.
- An app that is not in our table counts only when macOS files it under social networking; App Store and System Settings are not messages.
- The card always exists on a Mac or elsewhere, because the Telegram bot's part lives in it; only the part with the numbers disappears where there is no Dock.
- Read every 10 s at most, only while a page shows the card; one reading serves all pages for 5 s.
- The numbers exist only while Mouse & keyboard is on: switching it off removes the helper from the Mac. The card says so with a button.
- A locked Mac still answers: that is when he looks from his phone.

**A (helper), first, as it is the trial.** `native/desktop/Badges.swift` (new) and one case `badges` in `main.swift`: only the Accessibility check, no `ready()`. `trial/BadgeTrial.swift`. Answer: `{apps:[{id,name,badge,social}]}`, badge "" = none. The reading must look at the `AXError`: only "no value" or "unsupported" mean no badge, everything else is "could not read". Do not raise `SPEAKS`.

**B (server).** `src/messages/messages.apps.ts` (types and table: bundle id, web address, phone link), `src/desktop/desktop.client.ts` (`badges: 3000`; its timeout must not send `cancel`, like `frame`, or it ends an agent's work), `src/server/desktop.broker.ts` (`badges()`: wake, link, call the helper; not through `request()`, which watches the owner's hands), `src/server/messages.api.ts` (GET /api/messages, POST /api/messages/open; agents refused), registration in `api.routes.ts`, `ops.catalog.ts`, `topics.ts`.
- `GET` → `{state: "ok"|"off"|"permission"|"unsupported"|"failed", at: number|null, here: boolean, apps: [{id, name, badge, count: number|null}]}`; `count` null = the badge is no number.
- `open {id}`: only an id of the last reading, and only when `here` (a loopback address or one of this Mac, no proxy header; not `!ownerElsewhere`, which says "here" when unsure).

**C (page), after B's first commit.** `workspace.dock.messages.tsx`, `messages.window.ts` (new), `workspace.dock.telegram.tsx` (numbers above, the bot below), `workspace.layout.ts` (id `telegram` stays, title "Messages"/"Pesan"), `view.tab.allow.ts` (`"card:messages": "never"`).

**What it says:** "3 unread" · "New messages" (badge is no number) · "No unread badge" · "No chat app is running on this Mac." · "Turn on Mouse & keyboard to see unread numbers." + button · "Accessibility is off, so the numbers can't be read." + button · "Not known since 14:02." / "Not read yet." · "Your browser blocked the window." + link.

**Checked since:** bundle ids, web pages and phone links are in the research note, section 8. WhatsApp and Slack cut our reference to their window, so a second click would open a second one. Therefore: on the Mac where the real app runs, a click brings the real app forward (`open`), no window. Elsewhere the page remembers for this visit that it opened that app and the button says "Open again", so a second window is his choice, never a surprise.

**As built:** `here` counts only a loopback address (`isLocal`), not another address of this Mac: a page opened over the network gets the web address or "Open it on the Mac".

**Still to check:** the phone links on a real iPhone and Android.

## Step 2: the numbers of his other Mac (architect's plan of 31 Dec, second round, with my choices)
**Why:** Telegram and WhatsApp mostly run on his laptop, and he looks at the dashboard of the office Mac. Without this the card there is empty.

**Road:** the node stream. The laptop's host already keeps one ssh child open to every node (`nodes outbox --follow`): envelopes go node → laptop, JSON lines go laptop → node on its stdin. Both old ends ignore keys they do not know (`src/nodes/nodes.follow.ts`, `onEnvelope` in `src/nodes/nodes.supervisor.ts`). Nothing to link, no second connection.
- Dropped: linked devices (`src/peers`), because the office Mac knows no device as his own, so it would carry nothing without a step from him.
- Dropped: a permission rule for agents that run `nodes outbox --follow`. All they could do is fake or see a number; a question to the owner costs more than that is worth. An agent's own `--follow` gets no link at all.

### What goes over the line
```ts
/** One app as it leaves a Mac: the app and its badge, nothing else. */
interface SharedApp { id: string; name: string; badge: string | null }
/** watch: a Messages card is open on the sender's side. badges: the sender's own apps; [] = it has none to tell any more. */
interface LinkFrame { watch?: boolean; badges?: SharedApp[] }
/** The last numbers another Mac gave; `at` by this Mac's clock. */
interface OtherMac { name: string; at: number; apps: SharedApp[] }
```
Laptop → node: a stdin line `{"watch":true}` or `{"badges":[…]}`. Node → laptop: the same two keys in an envelope.

### Who does what
- **Hub** (`src/messages/messages.link.ts`, in the host's memory, never in a database): knows the open links, the last numbers of each, and whether a card is open here or there.
- **Three host verbs, all with the dashboard key:** `messages.follow {key, principal?}` (stream of `{type:"messages"} & LinkFrame`), `messages.give {key, principal?, watch?, apps?}`, `messages.others {key}` → `{devices: OtherMac[]}`. With `principal` it speaks for a laptop that follows this node, and only one that role.json lists; its name comes from role.json, never from the wire. Without it, it is this Mac's dashboard.
- **Dashboard server:** reads the badges (only it can), and only while its own card is open or the hub says `watch`.

### Rules
- `messages.others` also marks the card as open here for 30 s. While it is open, every link hears `watch: true` at once and again every 60 s; when it closes, `watch: false`.
- A `watch: true` that is not repeated ends after 150 s.
- Own numbers go out only to links that watch: at once on change, else every 60 s.
- A Mac sends only its own reading. It never passes on another Mac's numbers or `watch`.
- Other numbers are fresh for 150 s, old until 30 min, then gone. A host restart forgets them.
- From the wire: at most 40 apps, id `/^[\w.-]{1,155}$/`, name ≤ 60 and badge ≤ 12 characters without control characters; what does not fit is dropped, `count` is worked out again here, no value is logged. A line with badges over 16 KB is dropped.

### What the page gets
`MessagesApp` gains `from?: { name: string; since: number | null }`: the app does not run on this dashboard's Mac; the number is of the Mac `name`; `since` is set when the number is old.
- The same app on both Macs is one row, the row of this Mac, with the higher number: it is the same account, a sum would count twice. An old number of the other Mac is then ignored.
- Our Mac is off, without permission or not a Mac: its line stays as it is, and the other Mac's rows still show.
- A row of the other Mac says "on air-malik", and "on air-malik · as of 14:05" when old. A click opens the web page, as today from another computer.

### Icons of the other Mac's apps
The office Mac has neither Telegram nor WhatsApp, so without this every row there shows a letter.
- `SharedApp` gains `icon?`: the app's 64 px PNG in base64. It goes over the line once per watch and app and again after 5 minutes (the other side may have restarted), never with every number.
- From the wire: at most 16,384 characters an icon and 131,072 in one list, and it must start like a PNG; what does not fit is dropped and the app stays, with its letter. A line with badges may be 163,840 bytes.
- The hub keeps an icon as long as the app's numbers. The page is told by `from.icon: true` that there is one, and `GET /api/messages/icon` serves it.
- Making an icon never delays the numbers by more than 2 s: they go without it, and it follows with the next reading.

### Cases
1. Laptop asleep: "as of" after 150 s, gone after 30 min.
2. An old version on one side: only this Mac's apps, no error and no log line.
3. The laptop's dashboard is closed: its rows get old and go. No permission there: it sends `[]`, its rows go at once.
4. Two laptops: both are shown. A chain of nodes: only the direct neighbour.
5. The card closed for an hour: no reading and nothing on the line but today's heartbeat.

### Parts
0 contracts → A1 hub and verbs, A2 both stream ends, B server, C page (no shared file) → a reviewer → a trial with two hosts on this Mac.

Later, on its own: from a computer that has the app itself, "Open the app on this computer" (`tg://`, `whatsapp://`) in the row's menu, remembered for the next click.

## Step 3: Telegram whole in the card (my design of 1 Jan 2027)
Facts: docs/research/telegram-personal-link-2027-01.md. He said yes to it on 1 Jan ("Ya, lanjutkan").

**Looked at and dropped:** Telegram's "Chat Automation" (his bot connected to his profile). It needs no registration, but it has no groups and no older messages, and it can only answer within 24 hours.

### What he does, once
1. Card, "Connect". A button opens my.telegram.org; the card gives the words for the form with a copy button each.
2. He copies the whole result page and pastes it into **one field**. The page finds both values itself; only they leave the page. If the hash is shown as dots, the card asks for the hash alone.
3. The QR code appears at once. He scans it from Telegram on his phone (Settings, Devices, Link Desktop Device). With two-step verification he types that password once; it is never stored or logged.

The registration numbers stay on this computer. Shipping them with the app, so other people only scan, is his decision for later.

### What he sees
- **Closed card:** the unread number and the newest names, as today; the account's own number replaces the one from the Telegram icon.
- **Open card:** his conversations, Telegram's order, five a page: picture, name, last line, time, unread. WhatsApp and the others stay rows under them, then the bot's part, unchanged.
- **A click on a conversation** turns the card's body into that conversation: back arrow, messages, typing box. Expand opens the same conversation large, with the list beside it. In the drawer (a phone, a narrow window) the conversation covers the whole drawer; the large layer would lie behind it.
- **Shown:** text, answers, photos, sender names in groups, ticks. A video, voice message, file, sticker, poll or place is a line with its kind, name and length and "Open in Telegram".
- **Not listed:** channels (the API terms want their adverts shown too) and secret chats (they exist on one phone only). A group with topics is listed with its number and opens the real Telegram.

### Rules
- **Read** is only sent for messages that were on his screen, in the open conversation, with the page in front.
- **Sent once.** The page makes a key for each message; the same key is Telegram's `random_id`, so "Try again" can't send twice.
- **Nothing on disk** but two secrets in the existing vault: the registration (`personal-chats-app`) and the session (`personal-chats-session`). Both are host-only: no agent and no `secret get` reads them. mtcute runs with memory storage. No name, text, id or phone number in a log line.
- **Agents:** the API answers 403 to them, the command guard knows the address and the modules, and the page's parts carry `data-drive="private"`.
- **Alive only while a page shows it.** `GET /api/chats` is the heartbeat; two minutes after the last one the connection closes. The list stays in memory, so coming back shows it at once with "as of", then fresh.
- The library loads on first use, never at the server's start.

### Shapes
`src/chats/chats.types.ts` is the contract for both sides.

### How the page hears of a change
The server sends `{ type: "chats" }` over the managers' socket, at most one per 0.7 s, without any content; the page then asks `GET /api/chats`. It is not one of the data topics (`topics.ts`): those make the whole page read again, and a busy group writes every second.

### Parts
| Part | Files | Who |
|---|---|---|
| 0 contract | `src/chats/chats.types.ts` | me |
| A server | `src/chats/chats.{vault,map,feed,link}.ts`, `src/server/chats.api.ts`, `api.routes.ts`, the frame in `managers.ws.ts` (the guard's lists are done, by me) | one worker |
| B connect | `src/web/components/chats.connect.tsx`, `src/web/lib/chats.paste.ts`, its words | one worker |
| C1 store and words | `src/web/lib/chats.{client,store,use,say,words}.ts`, `src/web/components/chats.face.tsx` | done |
| C2 conversation | `src/web/components/chats.thread.tsx`, optional props on `PeopleBubble` and `PeopleComposer` | one worker |
| C3 list and card | `src/web/components/chats.{list,view}.tsx`, the card itself, its large layer | one worker |

Then a reviewer, pictures with made-up conversations, a critic, install on this Mac, and his link as the real trial.

### After the review (1 Jan): one rule each
1. **Opened far behind.** `firstUnread` is null only when nothing is unread. When the first unread message is older than the page it is the number after the last read one. The page loads back to it for up to 200 unread; above that it opens at the newest.
2. **Seen** means: the conversation's box is inside the window, the page is in front, and the chat has unread messages or the hand-set mark. A box he scrolled away with the column counts as not seen.
3. **An agent's browser is open (409).** His chats are hidden with one sentence that says why and a link to the browsers. Nothing he wrote is lost; it all comes back by itself, the open conversation too. A 403 still shows nothing.
4. **Linked, but no list** (no network, refused registration, failure): the heading with "Disconnect" stays, so there is always a way out. A refused registration shows the form.
5. **Channels** cost nothing: their posts are dropped before anything is asked.
6. **Nobody looks:** a question that has to connect starts the two-minute clock when it is not running, and closing drops the questions still planned.
7. **No answer to a message that was handed over** is `unsure`, not "not sent". The page asks once more by itself with the same key; after that it says "It may have been sent".
8. **A message that failed** marks its row in the list too.
9. **A quote from another chat** has no number (`quote.id` is ""), so it is not a button.
10. **Disconnect** also removes the unsent texts kept in this browser for these chats.

### Limits, set before the trial
Memory at most 60 MB more while connected; list in 3 s after the card opens; a sent message on his phone in 2 s; a message he gets shows in the card in 3 s. What misses its limit is fixed before I call it done.

### Later
Playing voice messages, sending pictures, topics, "Open the app on this computer" in a row's menu.
