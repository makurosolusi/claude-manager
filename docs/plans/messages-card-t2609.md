# One card for his messages: Telegram, WhatsApp and others (T-2609)

Facts and sources: docs/research/personal-messengers-2026-12.md (31 Dec 2026). This is the design; nothing is built yet. Building starts after the terminal and the voice work.

## What he asked
"A fast Telegram or WhatsApp: for example something in the widget, so I quickly know that a message came in, answer it quickly", also for other apps, "we already have a browser we can use", and my opinion.

## Decided
1. **One card "Messages"** ("Pesan") in the Overview for all apps, not one per app. Closed: the number of unread messages. Open: the newest conversations with name, last line, time, unread count.
2. **Telegram goes first and lives whole in the card**: Telegram allows other clients on a personal account. Click a conversation, read the last messages, type, Enter. He links it once by scanning a QR code with his phone. Library: mtcute (MIT, works with Bun, says it needs under 50 MB).
3. **WhatsApp is counted, and answered in the real WhatsApp.** There is no official way into a personal account; linking an unofficial client can end in a ban (WhatsApp's own help page). So:
   - the card shows how many are unread, read from the title of a WhatsApp Web page that our own browser keeps open;
   - a click opens the real WhatsApp in a small window of the browser he is using (on a phone: the WhatsApp app). He types there himself. Nothing is sent, clicked or read inside WhatsApp by our software.
4. **Other apps** (Instagram, Slack, LINE, Teams ...) work as WhatsApp does: a count from the page's title, a click opens the real app. Adding one means choosing it from a list.
5. **Agents do not read these messages.** For Telegram it is a rule, not only a choice: its API terms (1.5) forbid using data from it for AI. The card says so once, where an app is linked. What he copies to a manager himself is his own act.
6. The existing Telegram card (the bot that connects him to claude-manager) becomes a line in this card, so there are never two Telegram cards.

## Why not the other ways
- Unofficial WhatsApp libraries (Baileys, WAHA, whatsmeow): ban risk, look-alike packages that stole messages in 2025 and 2026.
- WhatsApp Web shown as a live picture inside the card: typing over his mobile network would lag, and the terms can be read as forbidding a picture served to a second device.
- WhatsApp Business with Meta's API: official, but no groups, a business number, and charged after 1,000 messages a month.
- Reading macOS notifications: no public way; needs access to the whole disk and only shows previews.

## What only he can do
- Register the app at Telegram once (about 2 minutes; tied to his phone number). Every later user only scans the QR code. The registration is the app's, so its owner answers for how the app behaves; the key is stored as a secret and is not put into the public repository until that is decided.
- Scan one QR code for each app.

## Try before building
1. WhatsApp Web kept open in our browser on the office Mac: memory after 1 hour (stop above 400 MB: 8 GB machine), whether the title carries the count when the page is hidden, whether it stays linked. It needs his QR code, so it waits for a moment when he is there.
2. mtcute under Bun: QR login, last 20 conversations, one sent message to "Saved Messages", memory after 1 hour. Needs his registration.
3. A small window opened from the card on his laptop: opens at once, comes back to the front on the second click instead of opening again.

## Order
1. Card with the count and the small window, for WhatsApp Web and Telegram Web (no registration needed).
2. Telegram whole in the card.
3. The list of other apps.

## Wrong if
- A message is sent, marked as read or opened without his click.
- The count needs a page that slows the office Mac down.
- A conversation's text is written to a log, a transcript or an agent's context.
