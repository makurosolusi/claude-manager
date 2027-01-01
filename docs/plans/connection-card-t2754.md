# The connection card beside the chat (T-2754)

The owner, 1 Jan 2027: a card for the connection in use, with its total tokens, how much is used, the percent and what else is
needed to watch it at a glance, and it must keep itself up to date.

## What was there

The host already asks a proxy `GET /v1/usage` while a chat runs on it, every 5 minutes (every minute from 70% used), for the
warnings at 80% and 95%. The page shows the answer only as one line in Settings › Claude › Connections, and it can be 5 minutes old.

## What the card says

Beside the chat, right under "Needs you" and "Since you left", open by itself:

1. The connection's name and its state, as in Settings.
2. The share used, large, with a bar: normal below 80%, warning from 80%, danger from 95% (the levels of the warnings).
3. Used of total, and what is left, in tokens, with two decimals above a million so that it is seen to move.
4. The speed of the last hour and when the quota is empty at that speed.
5. The central Claude account: the 5-hour and 7-day share and when each resets.
6. Who uses it: this chat, its helpers, other chats.
7. When it was read, and a way to all connections.

Folded, it is one line: the share and what is left.

## How it stays live

- While the card is on a visible page it reads `GET /api/claude/connections/meter?chat=<id>` every 15 seconds.
- That read makes the host ask the proxy again when its last answer is 12 seconds old or more. All pages and the minute timer share
  one call per token and route. With no card on a visible page the 5-minute rhythm stays as it was.
- The live read runs the same code as the timer, so the card, the warnings and the "used up" mark can never say different things.
- The speed has one source: `paceOf` in `connection.quota.ts`. The warning's "may run out around" uses it too.

## Decided

- The card follows the chat: after a failover it shows the new connection by itself.
- No reset time of the token quota: the proxy's own is not reliable and is not read.
- A proxy that does not count, or the Claude login, gives a small tile with one plain line, no empty bars.
- The answer never holds a token. Nothing is written by the page.

## Shape

`ConnMeter` in `src/claude/connections.types.ts`.
