# On screen: follow-ups go to the program he is in (T-2674)

Owner, 31 Dec 2026: he told a manager to open the calculator, then asked "10 x 9 sama dengan berapa"; it answered at once,
without the calculator. He suggests an agent of its own for the mouse and keyboard, a button, or something better.
Release 3.38.0 waits for this (his words, 17:30).

## What is wrong
The quick agent of voice commands (docs/plans/voice-commands-build-t2373.md) judges every sentence alone, and typed chat does
not reach it at all. Nothing says that he still works in the program he just opened. Trial with the real model, Calculator in
front, 3 rounds: "10 x 9" used it 3 of 3, the same sum in words 1 of 3, "Kalau ditambah lima belas?" 1 of 3, a work question
was kept apart 3 of 3, words for an open note were held back 3 of 3.

## The answer
One mode, "On screen", done by the quick agent that exists, for spoken and typed words. It turns on by itself when an order
opens or uses a program, by hand from the + menu, shows a small sign with the program's name and a ×, and ends by itself.
Not chosen: a manager of its own (he would have to choose first), a button only (he would have to remember it), every typed
message through the quick agent first (1.1 s on each), the manager doing it itself (12 to 15 s per follow-up).

## Typed words
A check in the page, no model: ordinary messages lose no time. Only these go to the quick agent first:
- messages that begin with a screen verb: buka, jalankan, klik, ketik, tekan, gulir, tutup, open, launch, click, type, press,
  scroll, close;
- any short message while the mode is on in this chat.

Never: over 200 characters, several lines, attachments, mentions, replies, "/" commands, code, file paths, task numbers, Ask,
Send now. A wrong candidate costs about 1.1 to 1.5 s and 3.5 s at most, then the manager gets it unchanged. His bubble shows
at once. For other languages the mode still turns on when the manager itself uses the Mac, or from the + menu.

## The state
`src/server/quick.mode.ts`, in memory, one for this Mac: manager, program, Mac, when and what was last done, passes in a row.
- On: a quick order did a step; the manager itself used `desktop` (never one of its workers); or by hand.
- Kept by every screen order.
- Ends: 5 minutes without one (the waiting session's own limit, so no extra process), ×, "selesai", "cukup", "done", the
  program was closed, 2 passes in a row, Mouse & keyboard turned off, another chat takes the Mac.
- Waits, with the reason in the sign: locked, his hand, another agent (named). His hand never ends it: typing in the dashboard
  is his hand too.

## The prompt
`quickPrompt` says which program he works in and what was done there last, and that typed words are never HOLD. Rules for that
case stand before the HOLD rule: do it in the program and never from the head; a sum goes on from the result on the screen; in
a writing program plain words are typed as said; in doubt the program; work questions and orders, and an answer to what the
manager just said, are PASS and never typed; end with LOOK and say the result in one sentence.

## On the page
As ChatGPT's "Work with Apps", whose banner over the chat bar shows the program in use; the × is ours.
- Above the box: `On screen · Calculator · <Mac> ×`; while it waits: `Waiting: <name> is using the mouse`.
- + menu: "On screen".
- In the chat: his words, the steps and the result, as spoken orders show today.
- Off, locked or another device: one sentence, then his words go to the manager.

## Cases that must hold
1. "Buka kalkulator", then "10 x 9 berapa?": counted there, "90" said.
2. Then "kalau ditambah 15?": goes on from 90, "105".
3. Then "laporan penjualan sudah selesai?": the manager answers, the mode stays; it ends after a second one.
4. "Buka Notes, catatan baru", then "beli telur sama kopi": typed there.
5. "10 x 9 berapa?" with nothing opened: answered, no mouse.
6. In the mode, spoken: a friend or a TV talks: nothing is typed.
7. In the mode, typed: a long work order: to the manager, unchanged, no wait.
8. Program closed, his own hand, "selesai", long silence: it ends or waits, and he sees it.
9. A worker uses the mouse: one waits, and he sees who has it.
10. He sits at the laptop: the sign names the Mac.
11. Notes open and the manager just asked "Mau saya mulai sekarang?", he answers "ya lanjutkan": to the manager, not typed.

## Build
0. Prompt, shapes and the trial, alone: `src/voice/quick.{words,types}.ts`, `test/quick.words.test.ts`, `test/quick.trial.ts`
   (run by hand, real model, nothing moves).
   Go on when cases 1, 2 and 4 use the program 9 times in 10; 3, 7 and 11 always PASS; 6 always HOLD; 5 never moves; the first
   step comes in 1.5 s at the median. Stop after two rewrites, or when work is typed into a program once.
1. Server: `src/server/quick.{mode,turns,order,steps,ahead,notes,past,api}.ts`, `desktop.api.ts`, tests.
   Looks read the program behind the browser. An order refused as "paused" before its first step waits. Typed HOLD, or SAY
   without a step, becomes PASS; SAY after steps comes back as `said`.
2. Typed route: `src/web/lib/screen.{gate,typed,mode}.ts`, `quick.client.ts`, `workspace.active.foot.tsx`, tests.
3. Page: `src/web/components/screen.chip.tsx`, `workspace.composer.tsx`, `quick.row.tsx`, `quick.past.row.tsx`,
   `src/web/lib/quick.past.ts`, tests.
4. Guide for agents and the changelog.

1 to 3 run side by side: no file is shared. The engine, the broker, the gate and `conversation.loop.ts` stay as they are.
Way back: take out the route in `workspace.active.foot.tsx` and the prompt's argument.

## Not known yet
- Whether his Enter key counts as his hand and holds a typed order up to 5 s (tried first by 1).
- Whether an agent id tells the manager from its worker; if not, that way of turning on is left out.
- The page budget: about 2 kB were left (test/web.budget.test.ts).
