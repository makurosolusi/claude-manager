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

# Details, decided
Shapes: `src/voice/quick.types.ts` (`QuickCall.do` on and off, `typed`, `app`; `QuickMode`; `QuickOut.said`, `.mode`; `QuickPast.said`, `.typed`)
and `src/voice/quick.words.ts` (`QuickWorks`, `QuickMore`, the last argument of `quickPrompt` and `againPrompt`). They stand; nobody
changes them. "Mode" below is the on screen mode, "front" and "behind" are the engine's words (`src/guide/guide.desktop.ts`).

## D1. Server
1. `src/server/quick.mode.ts`, in memory, one mode per Mac. Made once for the process, so it lives when no turn was made yet.
   It holds manager, app (null: not known), last use, the last 6 steps done, passes in a row. What `quickPrompt` needs comes out
   as `QuickWorks`; what the page needs as `QuickMode`.
2. It turns on, or goes on with a fresh 5 minutes and 0 passes: an order of the quick agent did at least one step (spoken or
   typed); `do:"on"`; a manager's own use (9). The app is the one of the last look or list (`snap.app`, or the program it worked
   in behind). Another manager's order moves the mode to that manager.
3. It ends: 5 minutes without use; `do:"off"`; 2 judged passes in a row (late, busy and failed answers don't count); the program
   is not found at a look or list behind; the engine says off or unsupported; his whole message is one of: selesai, sudah, cukup,
   udah, sudah selesai, sudah cukup, done, that's all, stop (any case, a full stop or "ya", "ok" around it). Such a message is
   answered without a model with `{ kind: "steps", did: [], more: false, mode: null }` and kept in his chat (`past.keep`, end
   done), so his words stay and no manager turn is spent. Without a mode it is judged as any other.
4. His hand never ends it. `QuickMode.waits`: locked, stopped, paused, or busy with `who` when another agent holds the Mac; worked
   out from `broker.view()` when asked, never stored.
5. `handle`: every answer to go, more, on and off carries `mode` (null when this manager has none). `do:"on"`: refused with
   `{ kind: "pass", why, who?, mode: null }` when the engine is off, unsupported or without its permissions; otherwise on, with
   `app` from the call, else the program in front unless that is a browser, else null. GET gets `mode` as well.
6. Typed (`typed: true` on start and go):
   - engine off, unsupported, without its permissions: pass at once, no model;
   - start: the session and the facts only, no look (a look holds the Mac, and his typing would pause it);
   - go: no look when no program is known; with one, the look is `see` behind that program;
   - HOLD, and SAY without a step: pass. SAY after steps: not spoken; it is `said` in the answer and in what is kept;
   - an order refused as "paused" before its first step waits up to 15 s for his hand to rest, then ends as today.
   Spoken orders keep all they do today; their closing sentence is also given and kept as `said`.
7. A typed order, while the mode has a program, runs behind it, so the page he types in stays in front. In
   `quick.steps.ts`: a leading `app "<that program>"` is held until the next line comes; with one it is left out, alone (the
   list ends or a look is asked) it runs in front. A list goes behind only when `badSteps(steps, undefined, app)` has nothing to say; refused behind
   before anything began, for any reason but busy, locked, stopped, denied, never or secure, the same list runs once in front, and the
   rest of that order too.
8. Texts for the manager (`quick.notes.ts`): a typed order is "Order on his Mac", not "Voice order", and never "aloud".
9. A manager's own use: after an ok `run` with a done step in `agentRoute` (`desktop.api.ts`), not for the quick agent itself. Every
   worker sends its manager's id, so the host's status decides: the manager's own open call (`openCalls`, worker calls are not
   in it, check that) is a shell call with `claude-manager desktop`, and the turn it runs in began with his own words less than 5
   minutes ago. Never awaited by the route, silent on failure. If the host can't tell: leave this point out and say so.

## D2. Typed route
1. `src/web/lib/screen.mode.ts`, first load, tiny: `screenMode(managerId)`, `useScreenMode(managerId)`,
   `setScreenMode(managerId, mode: QuickMode | null | undefined, askedAt?: number)`: undefined changes nothing; with `askedAt`
   (`performance.now()` when a read was sent) an answer older than the last set without it is dropped.
2. `src/web/lib/screen.gate.ts`, first load, tiny, pure: `forScreen({ text, mode, images, question, dictated, reply })`.
   False: an image, Ask, dictated (the conversation has judged those words already), a pending reply, more than one line, over 200
   characters, a "/" at the start, a backtick, "://", a path (a word with a "/" and no digit on both sides of it, "~"), `T-12`,
   `#12`, "@name", a name of a code file (ts, tsx, js, jsx, json, css, html, md, py, sh, swift, sql, yml), or a work word: test, tes, build, commit,
   push, merge, deploy, branch, PR, git, bun, npm, script, server, release, rilis, worker, agent, manager.
   Then: the mode is on, or the first word after polite ones (tolong, coba, mohon, bisa, ayo, sekarang, lalu, terus, please, can you, could you, now,
   then) is: buka, bukain, bukakan, jalankan, klik, ketik, ketikkan, tekan, gulir, tutup, open, launch, click, type, press, scroll, close.
3. `src/web/lib/screen.typed.ts`, loaded when first needed: `warm(managerId)` (one `start` a minute), `turnScreen(managerId, on)`
   (on, off; sets the mode, resolves to the answer) and `runTyped({ managerId, text, off, send })`, where `off` takes his held
   bubble away and `send` is the ordinary send. It never throws and always ends in exactly one of: the order did it, or `send()` once.
   - `go` on a new turn (one page id for all, turns from 1), 4 s at most. No answer: `leave`, `off()`, `send()`.
   - steps: resolve true at once, the bubble stays; `setQuickRow` with `typed: true` follows `more` to the end
     (as `conversation.quick.turn.ts` does, with the same lost, stop and retry rules). Over without a note: `await orderShown(managerId, key)`
     from `quick.past.ts`, then `off()`. Over with a note: stash it, `off()`, `send()`, then told or untold.
   - pass, hold, say, an error: a note is stashed, `off()`, `send()`.
   - 403 with code `local-only`: this page asks no more until it is loaded anew.
4. `workspace.active.foot.tsx`: `onSend` asks the gate; a candidate takes `out.hold(t)` at once and then the lazy module; if that can't
   be loaded: `off()` and the ordinary send. While one is being judged, the next message of that chat waits for it, so the order of
   his words stays. `onDraft` warms when what stands in the box is a candidate of 4 characters or more. Send now never asks the gate.
5. `quick.client.ts`: `QuickRowState` gets `typed?: true` and `said?: string`; `stashNote(..., typed?)`; the line is
   `On screen (order …): …` for typed words, `By voice (order …): …` for spoken ones; `src/tasks/pointing.line.ts` reads both.

## D3. Page
1. `src/web/lib/quick.past.ts`: `orderOf` keeps `said` and `typed`; `loadPast` gives `mode` with its `askedAt` to `setScreenMode`; the
   repeated read also runs, every 5 s, while this chat's mode is on; an ended typed order moves to the chat as soon as the list
   holds it (no 4 s in the row); `orderShown(managerId, key)` resolves when the list holds the order or the tries are over.
2. `src/web/components/quick.row.tsx`: typed: labelled "On screen", his words are left out (they stand in the chat); `said` in normal
   text size at the end, for spoken ones as well.
3. `src/web/components/quick.past.row.tsx`: `said` first, as an answer in normal text, then the muted line with the steps; the chip says "On
   screen" for typed ones.
4. `src/web/components/screen.chip.tsx`, lazy, over the text field where `PointingChip` stands and built like it:
   `On screen · Calculator · Studio ×` (without a program: `On screen · Studio ×`); while it waits, below or behind it: another agent:
   `Waiting: coder is using the mouse`, locked: `Waiting: the Mac is locked`, his hand: nothing (he knows, and it would blink with every key).
   × calls `turnScreen(id, false)` and gives the text field the focus back. Its name for a screen reader: "Leave On screen".
5. `+` menu in `workspace.composer.tsx`: "On screen", a `menuitemcheckbox` with its state, in the group of upload and mention.
   Refused: one sentence where the chip would stand, for 6 s, from `whySay`; with "off" also a link to Settings of Mouse & keyboard.
6. `src/web/components/pointing.chip.tsx`: `byVoice` becomes a text that fits both ("With a note on this order").
7. Indonesian: "Di layar", "Menunggu: coder sedang memakai mouse", "Menunggu: Mac terkunci", "Keluar dari Di layar".
