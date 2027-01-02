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
- `ms` is 15000, however many pages are open, so a short break in the line is not heard. With 3000 beside a second page, a line
  silent for 3 seconds cut the sentence in 10 of 10 measured runs, and in 4 of them the reply moved to the other page.
- Lease over with no answer: the page holds where it is. Yes: it goes on. No: it drops that reply without telling the host.
- `vbye`, sent on `pagehide` and when the owner's voice is switched off here: the lease ends at once, the reply moves at once.
  After `pagehide` the page asks and reports nothing; shown again (`pageshow`, back/forward) it says itself once, as on a new line.
- A closed line says nothing about the page: only `vbye` or `until` counts, whatever the close code.
- After a server start nobody gets a yes or a clip for 15500 ms, except a page whose first `vpage` says that its lease is still fresh.
- That first `vpage` also carries `have` (the clips it still holds) and `done` (those it read), so a new server knows what is left.
- A hidden page falls silent 1 second sooner, for its timers may be late. Going on after a pause needs a fresh yes.
- Timers stand still while the computer sleeps, so the page also looks at its lease every 250 ms.
- His stop ends only what was first announced before it: the host says it again for a minute, and a newer report goes on.

## Which page

1. The page where the owner pressed play, go on or listen last: his hand wins. The page that speaks gets `vdrop`; the new one gets
   its yes after the old one said `vbye` or its `until` passed.
2. Else the page that holds the reply.
3. Else, for a new reply, the order `choose` has today (conversation, last input, visible).

A page that never asks (an earlier build) gets a reply only when no page that asks is connected. How long it speaks is estimated from
the text, and it gets at most 15.5 seconds ahead. Nobody else speaks before that time is over; then the older page is stopped.

## A watched screen (2 January 2027)

Apple Screen Sharing carries no sound. While this Mac's screen is watched from another computer (`voice.viewed.ts`: an established
connection to port 5900, asked at most every 15 seconds, when a page joins or reports and when a reply comes), a page on this Mac
that would play comes after every page that can sound elsewhere, and before one that cannot sound yet. A reply given to it and not
begun moves; a sentence is never cut. Alone, it still reads, and the server sends it `vunheard` so the page says where the sound is.
"On this Mac" means a loopback request to the dashboard's own port with no proxy header; an ssh tunnel on that same port looks alike.

## A page or this Mac (2 January 2027)

The host chooses between the dashboard and this Mac's own player once per message. An open page always comes first, also a hidden one
or one without a click yet (it shows "Click to hear"), for this Mac may stand in a room where he is not.

- The server counts the pages that said what they can do: `voice.pages { open, on }`, `on` being those with voice on. It tells the host
  at once when there are more or a switch changed, and every minute while one is open. A page less is told after 5 seconds, so a reload
  is never heard of. A page whose voice was switched off still counts as open.
- Numbers younger than 2.5 minutes decide: one page on, the dashboard; all off, nobody, and the reply says why; none open, this Mac.
  Older ones count for nothing (the server is gone): then a page that said in the last 2 minutes that it can play, else this Mac.
- This Mac plays only unlocked and while its screen is not watched from another computer. That last rule holds for notices too; for
  the rest they choose their place as before.

## Nothing is lost

- Paused: the reply stays with that page for as long as its line is open. A new reply waits behind it when the owner's last input
  was there; otherwise the page he uses now reads the new one, and the paused rest stays where it is.
- The page is gone (no `vask` until `until`): the reply goes on in the next page from the start of the sentence that was cut.
- The next page has had no click yet: it still gets the reply, keeps the clip and shows the bar "Click to hear"
  (`clipHeld`), also when it is hidden at that moment. A page he opens after it (a reload) takes the reply from it, unless it opens
  in the background; a page that only comes back on a new line does not.
- Sentences made while no dashboard is connected: the host keeps the announcements of the running reply (at most 60 s) and sends
  them when a dashboard is back; `takeClip` keeps a page from playing one twice.
- Voice switched off in a page: what plays there stops at once.
- "Go on" pressed while the line is down: remembered; it goes on with the next yes.
- A turn keeps every sentence until it was heard (a report has up to 400). Over 150 MB in all, the oldest finished turn goes first.
- Turns that wait go to the reader one at a time; one whose end never comes blocks the next for at most 10 seconds.

## Known and accepted

- After a move up to one sentence is heard again.
- A page that wakes from sleep may sound for up to 250 ms (hidden: 1 second) before it falls silent.
- A page opened within 15.5 seconds of a server start does not count as newly opened.
- With a dead line the voice pauses after 15 seconds; with a server restart longer than that, until 15.5 seconds after the start.
- A page that dies without a goodbye (crash, closed lid) hands its reply to another page only after about 15.5 seconds.
- The server restarts, and then the only page that held the sentences dies: those older than 60 seconds are lost,
  as are older ones that no page had at the restart. The host no longer has their clips. No second voice is heard.
  The same when voice is switched off in that page before its line is back (random day 2946 of 5,500).
- Voice off in the only page: its reply waits 60 seconds for a page with voice on, then it is dropped.
- A page that paused and is gone longer than its lease loses the reply to another page.
- An earlier build: clips sent on its dead line are lost, and one sentence longer than about 15.5 seconds, given just before a
  server restart, may overlap with the next page.
- Voice switched off beside a conversation ends what the tab player was reading for another manager; no other device gets it.
- The host's clock is set back between a reply's first clip and his stop: that stop cuts nothing of it.
- A single page whose lease ran out before its line was back after a server restart waits until 15.5 seconds after the start.
