# Build: a conversation that answers only its owner (T-2469)

The design and its reasons: `voice-only-me-t2469.md`. This is how it is built, in small steps. Paths: W = `src/web/lib/`,
C = `src/web/components/`, V = `src/voice/`, S = `src/server/`, L = `src/speech/local/`.

Steps 1 to 3 need no voice print and end most of the complaint; then the paused reply (4), then the print (5 to 8).

## Settled
- A turn that no answer judged (no live words): asked once at its end, at most 1.5 s, then sent as today. It is that turn's only call.
- Silero v6 (9): only when a measurement asks for it.
- The engine's calls, all in the installed addon: `createSpeakerEmbeddingExtractor`, `speakerEmbeddingExtractorCreateStream`,
  `speakerEmbeddingExtractorIsReady`, `speakerEmbeddingExtractorComputeEmbedding`; sounds by name: `createAudioTagging`,
  `audioTaggingCreateOfflineStream`, `audioTaggingCompute`. Trial 1 (`docs/research/voice-trial-t2469.md`) says which model and thresholds.

## The prompt with HOLD
Replaces the last two sentences of the first paragraph of `QUICK_SYSTEM` ("Answer in exactly one of three ways, … counts as PASS."):
```
Answer in exactly one of four ways, with "SAY", "PASS" and "HOLD" in capitals. No other text: a plain sentence without SAY counts as PASS.

0. HOLD: his words are not for the manager, or you can't tell. The microphone is always open: he also talks to friends and on the telephone, thinks aloud, and a TV may run. Decide this first. HOLD keeps his words on the screen and he can send them with one tap, while PASS makes the manager act on them, so when in doubt choose HOLD.
- For the manager: orders and questions about its work, its replies, his projects, his Mac or his plans; an answer to what the manager just asked.
- Not for the manager: greetings and small talk with a person, food, travel and meeting up, things only a body in the room can do (bring, close the door, put it there), a telephone talk, news, adverts, songs and film lines, single exclamations.
- An unfinished sentence that could be the start of an order is for the manager.
- When the manager just asked something, any words that can be an answer are for the manager. A question or an order that fits its work is too, even when somebody else is in the room. So are words with its name, and thanks or a goodbye to it.
```
Two examples more, first in "Examples:":
```
<<<eh tutup pintunya dong>>>
HOLD

<<<iya boleh>>> with the fact "Manager's last reply: Mau saya mulai sekarang?"
PASS
```
Facts, a first line: `Manager's name: Amel` (left out when unknown). Just before "His words:", only when another voice was heard:
```
Another voice in the room was heard 3 s ago: he may be talking with that person. Words that fit a person as well as the manager are then HOLD.
```
Measured with exactly this text, 60 + 40 sentences: without the line 2 of 50 of others' sentences sent and 3 of 50 orders held;
with it 0 of 50 sent and 7 of 50 held (every one of them right after another person spoke). First text 0.84 to 0.94 s, as before.

## Interfaces
```ts
// V quick.types.ts
QuickCall += otherMs?: number          // ms since another voice was heard; absent = none
QuickOut.kind += "hold"; QuickOut += late?: true   // timeout or failure, not a real PASS
// V quick.words.ts
QuickFacts += name: string | null; QuickPart += { kind: "hold" }
quickPrompt(facts, screen, text, otherMs?: number)
// W conversation.gate.ts (new, pure)
type Voice = "his" | "other" | "agent" | "sound" | "unsure"
type Judged = "pass" | "hold" | "late" | "none"
gateOf(i: { pressed: boolean; voice: Voice; judged: Judged; named: boolean; other: boolean }): "send" | "hold" | "drop"
callsName(text: string, name: string | null): boolean  // first or last word; also "manager"/"manajer"
sameWords(a: string, b: string): boolean
sendsIt(text: string): boolean         // "kirim", "iya, buat kamu", "send it"
// W held.client.ts (new; store pattern quick.client.ts:54-67)
interface HeldRow { managerId: string; text: string; at: number; send(): void }
// W conversation.quick.turn.ts:15 and conversation.loop.ts:39
Taken += judged: Judged;  ConvDeps += name?: () => string | null
// print
POST /v1/voice (engine): audio -> { print: number[]; seconds: number; sound: string | null }
POST /api/speech/voice (raw audio; page, mic, pressed in headers) -> { voice: Voice }
DELETE /api/speech/voice -> { removed: boolean }
interface PrintFile { v: 1; model: string; mics: Record<string, { prints: number[][]; at: string }> } // key = sha-256 of mic label
```
**`gateOf`, first match wins:**
1. pressed → send
2. agent or sound → drop
3. other → hold
4. named → send
5. judged hold → hold
6. late or none → hold if `other`, else send
7. pass → send

**Stored:** only `appDir()/speech/voiceprint.json` (0600, folder 0700, pattern `S quick.past.ts:11-13`). Held rows and conversation samples stay in memory.

## Briefs
**1. Server HOLD**
- `V quick.words.ts`: outcome in `QUICK_SYSTEM` :20, name in `factLines` :68, `quickPrompt` :93, reader :120-139. HOLD after a step or SAY counts as pass.
- `V quick.types.ts`:8-50. `S quick.api.ts`:97 `callOf` copies `otherMs`. `S quick.facts.ts`:103 adds `callName`.
- `S quick.turns.ts`: `run` :112-128 clears held steps and settles `{kind:"hold"}`; `follow` :143 treats hold as "manager"; the deadline (:86) and failures settle with `late: true`.
- Tests: each outcome, HOLD split over chunks, HOLD after SAY, deadline. `bun test test/quick.*.test.ts`
- He sees: nothing yet. An older page rejects the unknown kind and sends as today.

**2. Gate and held row**
- New `W conversation.gate.ts`, `W held.client.ts`, `C held.row.tsx` (copy `C quick.row.tsx`). Mount at `C workspace.composer.tsx`:393 and `C companion.balloon.tsx`:89-94.
- The row reads "Heard, not sent" / "Terdengar, tidak dikirim" through `words()`, with one Send button. It fades after 12 s.
- Tests: the full `gateOf` table; name first, last and mid-sentence; Send twice sends once; fade.

**3. Page wiring** (after 1 and 2)
- `W quick.client.ts`:7 adds the kind.
- `W conversation.quick.ts`: owns the verdict. Reset, or speaking on (:172), gives none; `take` :70 gives pass or hold; `fail` :152 or `late` gives late. In `take`, hold behaves like pass and does not set `answered`.
- `W conversation.quick.turn.ts`:196 returns `judged`.
- `W conversation.app.ts`:170 passes `name` through `callNameOf` (`W manager.callname.ts`:7).
- `W conversation.loop.ts` `finishTurn` :166-224:
  - After `echoOf`, check `sendsIt` / `sameWords` against the visible row: send the held text once, clear it, stop.
  - Then `gateOf` with voice "unsure".
  - Move `cue("sent")` (:177) to after the verdict, or a held turn sounds as if it was sent. The fast order path keeps it.
  - Send in the row uses `quick.send(text)`, then `orderSent` (:232).
  - `pressed` is set by start, a tap or key that interrupts, and Send now, but not by quick's own `cut` (:95). It lapses if no speech begins within 10 s, and one real turn uses it up.
  - For a few seconds after a reply ends, run `echoOf` against its last words and drop silently.
- Harness: `fx.quick` in `test/conversation.harness.ts`. Update `src/guide/guide.voice.ts`.
- Tests: cases 1, 2, 4 (transcript), 7, 8 (404 = as today); no "sent" tone on hold; pressed never judged.
- He sees: friends' talk becomes a fading line instead of a message. **This step alone ends most of the complaint.**

**4. Paused reply and "stop"** (after 3)
- `W conversation.barge.loop.ts`:
  - `cutIn` :201 pauses into `r.held` with the position from `Playing.pause()`. It keeps the queue and does not tell the host.
  - `confirmCut` :223 makes the cut final on his own words. Hold, echo or no words → `resumeReply` :214, 0.3 s back.
- `W conversation.loop.ts`: in `onClip` :346, if `r.held && ev.quick`, call `stopReply()` before `queue.push`. Otherwise `queue.cut()` later deletes the new quick sentence.
- Ringtone taken for speech: if live words have worked in this conversation and none come within 4 s, resume.
- Only "stop": on a "brief" restore (`W conversation.bargein.ts`:123) stay quiet and transcribe the short clip. `isStopWord` → stop and tell the host; otherwise volume back, 1.5 s at most. Words that cut a reply never end the conversation.
- Change `test/conversation.bargein.loop.test.ts`:80-97 and :113-122, which assert the old behaviour. Add a note to `docs/plans/barge-in-root-t877.md`:160-172.
- Tests: cases 3, 5 (first word included), 6; quick clip while paused.
- He sees: a ringtone or a friend only pauses the reply; "stop" stops it.

**5. Engine print** (after trial 1)
- New `L local.voice.ts` (queue pattern `L local.tts.ts`:180-268). Export `addonAt` (`local.tts.ts`:50). Add set "voice" in `L local.pins.ts`:3. Route in `L local.server.ts`:76-91; wiring in `L local.engine.ts`:26 and `src/commands/speech.engine.command.ts`:18.
- **Add "voice" to the list at `L local.files.ts`:295, or cleanup deletes the model.**
- Tests: fake addon, missing model, crash, no content in errors.

**6. Compare and store**
- New `V voice.print.ts` (compare; every threshold and the model id in one constants block) and `V voice.print.store.ts`.
- Tests: made-up vectors, model change drops old prints, file mode 0600, nothing logged.

**7. Route** (after 5 and 6)
- New `S speech.voice.api.ts` (copy `S speech.warm.api.ts`; raw audio check as in `S speech.api.ts`:140). Register in `S api.routes.ts`:201, `src/control/ops.catalog.ts`:256, `S topics.ts`:31.
- It fetches the model in the background. Any fault, or under 1.5 s of speech → "unsure".
- Tests: owner only, fault, two pages.

**8. Page print** (after 4 and 7)
- New `W conversation.voice.ts`: `whoSpoke(clip)` runs in parallel with `transcribe` and is bounded, so it adds no wait.
- `W conversation.loop.ts` feeds `voice` and `otherMs`. `W mic.record.ts`:392 learns from pressed dictation. "Forget my voice" goes in `C voice.page.tsx`:127. Update the guide.
- Tests: trial 1 recordings as fixtures only if they are synthetic or public, never his voice.
- He sees: strangers are held even when their words sound like an order.

**9. Silero v6** (optional): `W vad.silero.ts`:11, `S vad.assets.ts`:19. Recheck thresholds first.

**Order:** {1, 2, 6} together → 3 → 4 → 8. Brief 5 can run beside 3 or 4, then 7. Briefs 3, 4 and 8 share `conversation.loop.ts`, so never run them together. Each ends with `bun test <its files>` and `bunx tsc --noEmit`.

## Cases 9 and 10
- **Two devices:** the conversation sample is kept per page and stored prints per microphone, so neither is compared with the other.
- **Another person presses the button:** that voice becomes "his" for that conversation only. It is not stored if far from the owner's prints. With no print stored yet, the first presser is learned; "Forget my voice" repairs that.

## Risks and rollback
- His own orders were held in 2/30, 2/20 and 3/20 of trials. The cure is one tap, a repeat, or the call name.
- Pausing was dropped on 22 Dec because the reply played on. Here the sound still stops at once; only the final cut waits for words.
- Trial 1 may change the model: only `local.voice.ts`, the pins and the constants change.
- Rollback: revert the brief. 1-3 do not depend on the print; without the "voice" files it behaves as today.
