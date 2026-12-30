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
POST /v1/voice (engine): audio -> { print: number[]; seconds: number }   // seconds = speech in it
POST /api/speech/voice (raw audio) -> the same, or { print: null } while the model is on its way and on any fault
// W conversation.voice.ts (new, pure but for the sample it keeps in memory)
nearness(a: number[], b: number[]): number                               // cosine
voiceOf(near: number, seconds: number): "his" | "maybe" | "other" | "unsure"
// under 1 s: unsure. other: below 0.216 (from 1 s), 0.25 (from 1.5 s). maybe: below 0.283, 0.339, 0.350 (from 1, 1.5, 2 s). Else his.
// "maybe" goes into the gate as "unsure" and sets otherMs for the judge of the words
```
**`gateOf`, first match wins:**
1. pressed → send
2. agent or sound → drop
3. other → hold
4. named → send
5. judged hold → hold
6. late or none → hold if `other`, else send
7. pass → send

**Stored:** nothing. Held rows and the sample of this conversation stay in the page's memory, so there is no setting and nothing to forget.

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

**5. Engine print and route** (6 and 7 went: nothing is stored, the page compares)
- New `L local.voice.ts` (queue pattern `L local.tts.ts`:180-268), 2 threads. Export `addonAt` (`local.tts.ts`:50). Route in `L local.server.ts`:76-91; wiring in `L local.engine.ts`:26 and `src/commands/speech.engine.command.ts`:18.
- Add set "voice" in `L local.pins.ts`:3: `wespeaker_en_voxceleb_resnet34_LM.onnx`, 26,530,589 bytes, sha256 `ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b`, from `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/`. Name WeSpeaker in the licences list (CC BY 4.0).
- **Add "voice" to the list at `L local.files.ts`:295, or cleanup deletes the model.**
- New `S speech.voice.api.ts` (copy `S speech.warm.api.ts`; raw audio check as in `S speech.api.ts`:140). Register in `S api.routes.ts`:201, `src/control/ops.catalog.ts`:256, `S topics.ts`:31. The first conversation fetches the model in the background; until then the print is null.
- Tests: fake addon, missing model, crash, owner only, no print and no content in logs or errors.
- He sees: nothing yet.

**8. Page print** (after 4 and 5)
- New `W conversation.voice.ts`, as above. The sample: the speech of the first turn, then of turns that were sent and are not "other" or "maybe", until it holds 5 s. A sample under 1.5 s judges nothing. Another microphone starts a new sample.
- `whoSpoke(clip)` runs in parallel with `transcribe` and is bounded by it, so it adds no wait. Late or null → "unsure".
- The agent's voice: one print of the first reply clip. Nearer to it than to the sample, while or just after a reply plays → "agent".
- `W conversation.loop.ts` feeds `voice`, `other` (another voice within 60 s) and `otherMs`. While a reply is paused, "other" resumes it.
- Tests: made-up vectors for each band, growing the sample, null print = as before. Never his voice as a fixture.
- He sees: strangers are held even when their words sound like an order.

**9. Silero v6** (optional): `W vad.silero.ts`:11, `S vad.assets.ts`:19. Recheck thresholds first.

**Order:** {1, 2} together → 3 → 4 → 8. Brief 5 can run beside 3 or 4. Briefs 3, 4 and 8 share `conversation.loop.ts`, so never run them together. Each ends with `bun test <its files>` and `bunx tsc --noEmit`.

## Added after the review of 1 to 3
- **3b, the gate's gaps:** words already sent do not go out again; the row waits while he
  speaks; a verdict counts only for the sentence it was given for; words nobody could judge because an order or another device stood
  in the way (`busy`) are held, not sent.
- **3c, always visible:** the held row stands above a running order's row, and outside the chat the companion's balloon has the words
  and Send.
- **3d, repeats:** only "kirim" sends the row's words. Words said again are judged like any other, because a friend and a TV repeat
  themselves too (measured on 30 December); when they go out, the old row leaves. This replaces step 3's "send the held text once". A
  first "hold" stays when a later question in the turn gets no verdict.
- **3e, without the balloon:** with the companion minimized, off, popped out or behind a full-screen picture the held words show in
  its own window or as the app's usual notice, with Send.

## Cases 9 and 10
- **Two devices:** the sample is kept per page, so no microphone is compared with another.
- **Another person presses the button:** that voice is "his" for that conversation only.

## Risks and rollback
- His own orders were held in 2/30, 2/20 and 3/20 of trials. The cure is one tap, "kirim", or the call name.
- Pausing was dropped on 22 Dec because the reply played on. Here the sound still stops at once; only the final cut waits for words.
- The thresholds come from public recordings. If his own turns are marked too often on this Mac, only the lower band stays.
- Rollback: revert the brief. 1-4 do not depend on the print; without the "voice" file it behaves as today.
