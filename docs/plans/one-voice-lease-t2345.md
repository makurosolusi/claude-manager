# One voice: a page speaks only while its permission is fresh (T-2345)

Replaces the hold/move timers of `src/server/voice.relay.ts`. They were patched case by case; an independent review on
30 December 2026 still found eleven ways to hear two voices or to lose an answer. All two-voice cases have one cause: the
server and the page each guess, from their own side of a broken line, whether the other one still speaks.

## The rule

A page makes sound only while it holds a lease. The lease is counted on the page's own clock from the moment it **asked**, so a
late answer never makes it longer. The server gives the voice to another page only when the last lease it granted must have run out.

- Page to server: `vask { n }`, when a clip for it arrives, then every second while it holds or plays a reply (also between two
  sentences, not while paused). The clip is fetched meanwhile, so the question costs no time.
- Server to page: `vmay { n, ms }`, or `ms: 0` for no. Lease end on the page = the moment `vask n` was sent + `ms`.
- The server notes `until = now + ms + 500` for the page it said yes to. No other page gets a yes before the latest `until`.
- `ms` is 3000 when another page that can speak is connected, else 15000 (one page only: a short break in the line is not heard).
- Lease over with no answer: the page holds where it is. Yes: it goes on. No: it drops that reply without telling the host.
- `vbye`, sent on `pagehide` and when the owner's voice is switched off here: the lease ends at once, the reply moves at once.
- A closed line says nothing about the page: only `vbye` or `until` counts, whatever the close code.
- After a server start nobody gets a yes for 15500 ms, except a page that says in its first `vpage` that it is reading.

## Which page

1. The page where the owner pressed play, go on or listen last: his hand wins. The page that speaks gets `vdrop`; the new one gets
   its yes after the old one said `vbye` or its `until` passed.
2. Else the page that holds the reply.
3. Else, for a new reply, the order `choose` has today (conversation, last input, visible).

A page that never asks (an earlier build) gets a reply only when no page that asks is connected, and it keeps that reply to the end:
nothing is moved away from it, and nobody else speaks until its line is closed and its clips would be over.

## Nothing is lost

- Paused: the reply stays with that page for as long as its line is open. A new reply waits behind it when the owner's last input
  was there; otherwise the page he uses now reads the new one, and the paused rest stays where it is.
- The page is gone (no `vask` until `until`): the reply goes on in the next page from the start of the sentence that was cut.
- The next page has had no click yet: it still gets the reply, keeps the clip and shows the bar "Click to hear"
  (`clipHeld`), also when it is hidden at that moment.
- Sentences made while no dashboard is connected: the host keeps the announcements of the running reply (at most 60 s) and sends
  them when a dashboard is back; `takeClip` keeps a page from playing one twice.
- Voice switched off in a page: what plays there stops at once.
- "Go on" pressed while the line is down: remembered; it goes on with the next yes.

## Known and accepted

- After a move up to one sentence is heard again.
- With two pages and a dead line the voice pauses after 3 seconds.
