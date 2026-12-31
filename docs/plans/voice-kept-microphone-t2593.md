# One microphone for the whole conversation (T-2593)

The spoken conversation writes down its own reply when that reply comes out of the built-in loudspeaker. Cause: every reply and every
turn opens a new microphone, and with it Chrome starts a new echo canceller that has to learn the room again. The trial
(`docs/research/voice-kept-microphone-trial-t2593.md`): one kept microphone leaves 84 % fewer leftovers of its own voice from the second
reply on. The first reply, about 2 s after a jump of the sound's delay, and a reply after a long silence do not get better.

## A. The page keeps one microphone

### Rules

1. **One `getUserMedia` per conversation**: `{ echoCancellation: true, noiseSuppression: true, autoGainControl: false }`. One owner holds
   it (a small module, for example `src/web/lib/conversation.kept.ts`); `listen()` (conversation.loop.ts) and `openBarge()`
   (conversation.barge.loop.ts) both ask it. The first asker opens it, later ones get the same stream at once.
2. **Its tracks live** through replies, tones, thinking, the pause of the voice and turns. `releaseMic` no longer stops tracks: it ends
   the recorder, the probe and the nodes of that turn. New per turn: recorder, chunks, probe, turn detector.
   Outside a turn and outside a reply that may be talked over, nothing reads or records it.
3. **Given back** (tracks stopped, the browser's sign goes out):
   - when the conversation ends, in every way it can end (End, error, leaving the page, an ended track in his turn);
   - when a reply begins while "Interrupt by talking" is off, as today: a phone then plays through its loudspeaker at full volume.
4. **A microphone that is gone**: an ended track is dropped. In his turn that ends the conversation with today's sentence. During a reply it
   ends talking over for that reply (`shut()`), as today. Between turns it is only dropped, and the next asker opens a new one.
   `onended` and `onmute` belong to whoever uses the stream now: a turn that is over must not react.
5. **Another device** (`devicechange`, for example a headset plugged in): the kept one is marked old and the next turn or reply opens a new
   one. Never in the middle of a turn or a reply. The event also comes several times in a row, and for loudspeakers.
6. **Late answers**: a microphone that arrives after the conversation ended, or was started again, is stopped at once (`keepStream`).
   Two askers at the same moment get one microphone.
7. **Refused or missing**: his turn ends the conversation with `micError` as today; a reply only goes on without talking over.

### His turn is made louder by the page

Gain control is off, so a quiet voice (-45 dB) would be heard in 91 % instead of 100 %. The page lifts it itself:

- In his turn: microphone → `turnSound(ctx, stream)` → `MediaStreamAudioDestinationNode`. Detector, level, recorder, live words
  (`conversation.live.ts`), companion ring and voice prints all get this same sound: `Mic.stream` is the destination's stream and
  `Mic.source` the last node of the chain.
- While a reply plays, and in a turn that began over it: the raw microphone, as today (`bargeStream`).
- `voices.mic(stream)` and `micReport` must read the settings and the label of the **real** track, not of the destination.
- The chain and its numbers are one constant object in one place; the final numbers come from the measurement (part C). Start with one
  `DynamicsCompressorNode`: threshold -30 dB, knee 10, ratio 12, attack 0.003, release 0.25. Its built-in make-up gain lifts quiet sound
  by about 16 dB and holds a loud voice.
- The room's noise is carried from one detector to the next (`floor`). A floor measured on the raw sound is not one of the lifted sound:
  each kind keeps its own, or it is converted. `CONV.MIN_LEVEL` (0.015) and `FLOOR_TIMES` keep their values unless part C says so.

### The page's own tone and the end of its reply

Until now the microphone opened about 0.3 s late, and that hid the end of the tone. Now it is open at once. One rule for both: **the page
has just made a sound itself** (a tone of its own, or the last clip of a reply). The recorder of the turn starts at once, but the turn
detector is given nothing until the sound has also left the loudspeaker: the context's `outputLatency` (0 when unknown) plus 0.12 s, at
most 0.4 s after the page's sound ended. His words in that time are in the recording; the padding (`TRIM_PAD_MS`) and the first speech
piece must reach back to them. No tone: no wait.

### Unchanged

Every check for its own words (`voices.plays`, `voices.atBar`, the tail of the reply, `phantomThanks`), the talk-over detector and its bar,
the held row, the pause and resume phrases, dictation (`mic.record.ts`), `talkover.check.ts`, all settings and sentences.
Gain control is never changed on an open track: the browser may start the microphone, and with it the canceller, again.

### Words

`docs/configuration.md` ("Conversation mic") says in one sentence that the microphone stays open until the conversation ends and that only
his turns, and what is said over a reply, are recorded. One changelog fragment, in the words of a user.

### Cases for the tests

Two turns and two replies → one `getUserMedia`, one live track; End → stopped; End while it is still opening → stopped when it arrives;
talk-over off → stopped at the reply, a new one for his turn; ended track in his turn / in a reply / between turns; `devicechange` in a turn →
the same one until the turn is over, then a new one, once; paused conversation and "manager lanjut"; the voice paused in the middle of a reply;
restart after a failed send; quiet sound reaches the detector and the recorder lifted, and raw over a reply; the detector gets nothing until the
tone has left; a word that begins in that time is in the clip.

## B. The check in a real Chrome (`scripts/voice.talk.check.ts`)

Today the sound of a scene is a file that Chrome reads from its beginning each time a microphone opens, and a turn is known by
`getUserMedia`. With one microphone per conversation both are gone. New way, which must give the same verdicts for today's page and the new one:

- The page's hook answers `getUserMedia` for sound with the stream of a `MediaStreamAudioDestinationNode` of its own context and plays the
  scene's sounds into it at their moments. No file, no `letOpen` wait. Constant quiet noise as in today's files, so it is never digital silence.
- A turn begins with the start of a new `MediaRecorder` (every turn and every talk-over makes one). Whether it is one over a reply is told by
  the reply (a clip of it sounds or is about to), not by the microphone's settings.
- `--record <folder>` or any other old option stays. Cases, limits and verdicts stay as they are.
- Order of proof: all cases on today's page give what they gave before; then the page of part A.

## C. The numbers of the page's gain

Silent, in Chrome's `OfflineAudioContext`, on the stored scenes (`/tmp/claude/v2593d`): his answers at -45, -35, -25 and -15 dB and the noise-only
turns, for: nothing; +15 dB with a soft limit; the compressor above; at most three other settings of it. For each: heard, words wrong,
loudest sample, and stretches of pure noise taken for a voice. The winner loses nothing at any loudness and adds no false voice.
