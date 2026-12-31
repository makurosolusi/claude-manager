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
2. mtcute under Bun: QR login, last 20 conversations, one sent message to "Saved Messages", memory after 1 hour. Needs his registration.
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
