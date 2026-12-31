# A terminal that prints without end (T-2598)

## What happens today

Seen on 31 Dec 2026 in Chrome with `yes` in a terminal of the panel:

- The server sends every piece of output at once, to every page, without asking whether the page keeps up. Nothing in the chain slows it down.
- The page's send buffer passes 1 MB, so `managers.hub.ts` `send()` closes the **whole** connection with 4408. The chat, the cards and every other terminal share that connection. The Terminal card says "Couldn't check Terminal".
- The page connects again, gets a fresh picture, and is flooded again. This repeats.
- While a picture is replayed the page drops everything typed (`replaying` in `workspace.shell.view.tsx`), because xterm answers old requests then. During the flood it is nearly always replaying, so Ctrl+C is dropped: one of six presses reached the server.
- That one press did not stop `yes` either. Why is not known yet: find it out first, with proof.

It is the same on `main` before the split terminals; it is not new.

## The rule

A page says how much it has drawn. A page that falls behind is skipped until it has caught up, then it gets the newest picture. Nothing waits for a slow page: the program, the agent's run and the other pages go on. (VS Code counts drawn characters the same way, but stops the program; a sleeping browser tab would then stop a build, so we skip instead, as tmux does for a slow client.)

## Server (`workspace.shells.frames.ts`, `managers.types.ts`, `managers.ws.ts`)

- New client frame `{ type: "shack"; id: string; bytes: number }`: the page has drawn that many bytes more. Not a number, negative, not finite, or for a shell this socket does not watch: ignored without an answer.
- `shsub` gets an optional `acks?: true`. Without it (a page from before the update, another client) nothing changes for that socket.
- Per socket and shell, with `acks`: `sent` and `acked` in raw bytes (snapshot bytes count too), both 0 at each `shsub`; `acked` never passes `sent`.
- `sh.data` goes out only while `sent - acked <= 512 KiB` and the socket's own buffer (`ws.getBufferedAmount()`) is under half of the hub's cap. Otherwise the shell is `behind` for this socket and its data is dropped.
- `behind` ends when `sent - acked <= 64 KiB` and the buffer is under that half: send one `sh.snapshot`, then live data again. Check all shells of the socket that are behind on each `shack` and on Bun's `drain` of that socket (a shell may be behind only because another one filled the buffer).
- `sh.size`, `sh.hint`, `sh.exit`, `sh.list` always go out. A shell that ended while behind still sends its last picture when the page has caught up.
- Encode a piece to base64 only when some page will get it.

## Page (`managers.socket.ts`, `workspace.shell.view.tsx`, `terminal.live.ts`)

- Whoever writes `sh.data` or `sh.snapshot` into an xterm reports the drawn bytes from xterm's own write callback, never at receipt. The socket collects them per shell and sends one `shack` for each 32 KiB or more. No timer. Collected bytes are forgotten at each `shsub` of that shell.
- Two xterms on one shell for a moment (panel and card) may both report: that only widens the window.
- What the owner does himself reaches the program also while a picture is replayed: keys, paste, IME text and mouse. Only xterm's own answers are held back. How to tell them apart: xterm's answers come from its parser, outside any event of the person; decide by the event being handled, not by looking at the bytes.
- The Terminal card keeps its last lines during the flood: never empty, never "Couldn't check".

## Done when

1. `yes` for 20 s in Chrome: the connection stays open (no 4408), a chat message typed meanwhile is sent, the card shows lines.
2. One Ctrl+C stops `yes`: the prompt is on screen within 1 s, 5 times out of 5.
3. `seq 1 200000`: the last line is 200000 and the prompt follows.
4. `sleep 100` + Ctrl+C, vim or less, a paste of 5 kB, and the normal prompt work as before.
5. A page that never sends `shack` behaves as before.
