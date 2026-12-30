# A conversation that answers only him, and only when he means it (T-2469)

Owner, 30 Dec 2026: the conversation is fluent, but ringtones, notifications and the agent's own voice interrupt it, and a
friend who talked to him became a prompt. TV and other people will do the same. His own idea, the word "manager" or the
manager's name, he finds weak himself. He wants something fit for production, and to be able to interrupt at any time.

Research: `docs/research/voice-who-speaks-2026-12.md`, `docs/research/voice-to-whom-2026-12.md`.

## Cause
The conversation asks one question of a sound: "is it a voice?" (Silero, `conversation.bargein.ts`). It never asks **whose**
voice, nor **to whom** it speaks. So each disturbance is not a bug of its own; they are one missing decision. Raising
thresholds would only trade false starts for a deaf conversation.

## What the research changed
- Words alone are a weak judge when others talk: 49 % right without knowing who speaks, 98 % with it (MP-Bench). So **whose**
  comes first, and **to whom** is judged with that knowledge.
- A voice print alone is weak on short words: about 16 % wrong at 0.5 s, 6 % at 1 s, 2 % at 2 s, and far worse when the voice was
  learned through another microphone. So one hard threshold on a stored print is not the design.
- Nothing has to be added to the app for it: the voice engine that is already installed here (sherpa-onnx) can compute voice
  prints and name sounds. Only a model of about 29 MB is new.

## Design: three gates, nothing to set up
**Gate 1: whose voice.** Three things that are already known replace a set-up step:
1. *The one who pressed the button.* The first words after he presses Conversation, or during dictation, are his. They are heard
   through today's microphone, in today's room, with today's cold. That is the best sample there is, and it takes away the
   weakness of a print learned elsewhere. It counts for this conversation.
2. *His voice from before*: dropped after trial 1. The sample of this conversation is the better one, and nothing has to be kept.
3. *What the agent is saying right now*: its voice and its text are known, so its echo is known too. A sound that is nearer to
   the agent's voice than to his, or repeats the reply's words, is dropped.
A decision is made on the *difference* (his voice against the agent's and against strangers), not on one number.

**Gate 2: to whom.** When it is his voice, the quick answer that already reads every utterance gets one more outcome:
"not for me". It sees the last turns, whether the agent just asked something, how long ago it spoke, and whether another
voice spoke in between. No extra call, so no extra wait.

**Gate 3: when unsure, show it.** A line "Heard, not sent" with one button, Send. It fades by itself. Nothing is lost silently, and
nothing runs by mistake: the manager acts on what it is told, so a wrong send costs more than a tap.
**His idea stays, as a shortcut.** The manager's name or "manager" in the sentence, or pressing the microphone, always
counts as "for me". It is never needed.

**Interrupting.** Any voice makes the reply quieter at once, as today. Only his voice stops it (about 1 s of speech), or a clear stop
word. A ringtone, a cough or a stranger: the reply gets its loudness back and goes on.

**Never locked out.** Without the model, with too little to compare, or on any fault: as today. A turn that starts with a button is
never judged.

## Trials before anything is built
Each with its limit written down first. Recordings only: no sound through the speakers, and nothing for him to do.

### 1. Whose voice (`docs/research/voice-trial-t2469.md`)
Public recordings of labelled speakers (Indonesian and near languages), the ringtones and alert sounds of macOS, the agent's
own voice, each also "through a room" and through the browser's compression.
Works when, with the first turn (3 s or more) as the only sample:
- from 1.5 s of speech on, at most 2 % of strangers pass and at most 5 % of his own turns are held back;
- ringtones, alert sounds and the agent's voice: at most 1 % pass;
- one check takes at most 150 ms and 100 MB on this 8 GB Mac.
Shorter than 1.5 s is measured only; there the answer is "held, one tap" unless the agent just asked something.
Otherwise: way 2, two models together or a target-voice filter (VoxLock); way 3, near and far voices told apart by the room's
echo in the sound; way 4, the button held while speaking.

**Outcome of trial 1 (30 Dec, 18:40): the voice is a hint, not a lock.** As a lock it misses its limit: at 1.5 s the best small model holds
14 % of the owner's own turns while 2.3 % of strangers pass. Ringtones and alert sounds: none pass. The agent's voice: 0.9 % pass.
Used the other way round it is worth having, because the words are judged too. Plain comparison with the first turn, WeSpeaker ResNet34:

| Marked "another voice" when below | Own turns marked | Strangers marked | Same sex |
|---|---|---|---|
| 0.25 (1.5 s) | 1.9 % | 79 % | 58 % |
| 0.34 (1.5 s) | 8.3 % | 92 % | 82 % |

What follows for the design:
- Below 0.25: held, whatever the words are. Between 0.25 and 0.34: only the judge of the words is told that another voice was heard.
  Reckoned with trial 2, talk of others that gets through falls from about 4 % to under 1 %, for about 2 % more of his turns to tap.
- The sample is the first speech of this conversation (up to 5 s of it), kept in the page and gone when it closes. Prints that grow with
  more turns gave thresholds that did not carry over, and one from another day was not measured. So **nothing is stored, and there is no
  setting**.
- One model, 26.5 MB, 46 ms for 1.5 s of speech. Mixing two models won one point for twice the cost.
- Not measured: the owner's own voice, microphone and room. The first check on this Mac comes before the thresholds count as final.

### 2. To whom
Sixty Indonesian utterances, as the listening model writes them: orders, answers to a question, talk with a friend, telephone,
TV, thinking aloud. The same waiting small model, the same prompt with one more outcome.
Works when no talk with others is sent (0 of 30), at most 2 of 30 orders are held, and the first text comes no later than now.

**Outcome of trial 2 (30 Dec, 18:10): way 1 works.** The same model and prompt, with the outcome HOLD added. The second set of 40 was
written before its first run and is harder: friends and telephone calls about work, tutorials, a friend read the question aloud.

| Prompt | Set | Others' talk sent | His orders held | First text, median / slowest tenth |
|---|---|---|---|---|
| today's | 60 | 30 of 30 | 0 of 30 | 0.93 s / 1.19 s |
| with HOLD, words only | 60 | 0 of 30 | 2 of 30, one no answer in time | 0.89 s / 1.50 s |
| with HOLD and who spoke | 60 | 0 of 30 | 2 of 30, one no answer in time | 0.87 s / 1.28 s |
| with HOLD, words only | 40, harder | 2 of 20 | 2 of 20 | 1.02 s / 1.30 s |
| with HOLD and who spoke | 40, harder | 0 of 20 | 3 of 20 | 0.98 s / 1.35 s |

So today's fault is reproduced (every word of others is sent), and knowing who spoke is what closes the last gap. What was held:
"menurutmu lebih bagus yang mana" and "terserah kamu" right after another person spoke, "terima kasih ya sudah cukup" (nothing to do),
and "amel tolong dong", because the prompt does not know the manager's name. From that, three more choices:
- The prompt is given the manager's call name. A sentence that opens or ends with it is sent without asking the model.
- *Say "kirim".* "Kirim" and "iya, buat kamu" send the held words, as Send does. The first build also sent words said a second time;
  that went on 30 December, because a friend who was not heard and a TV repeat themselves too. Words said again are judged like any other.
- No answer in time (about 1 in 50): sent when only his voice was heard, held when another voice was.

## Build, after the trials
| Part | Where | Result |
|---|---|---|
| A. Print | `src/speech/local/`: model pin, one call that turns a recording into a print | the page compares it with this conversation's first speech: his, another, unsure |
| C. Turn | `conversation.loop.ts`, `conversation.barge.loop.ts` | the gates; the reply goes on after a false interruption |
| D. To whom | `quick.words.ts`, `quick.order.ts` | the outcome "not for me" |
| E. Screen | the conversation bar | "Heard, not sent" with Send; states as the known products show them |
| F. Detector | Silero v5 to v6 | fewer sounds taken for speech |

## Clear voice: a tone is no "Terima kasih." and a short word is not lost
The recogniser writes "Terima kasih." for a ringtone, and "Ya." was too short to count as speech. The page's own detector tells them
apart: most frames of a spoken word score 0.95 or more (about 225 ms of "Ya.", 575 ms of "Terima kasih."), while no frame of the two
macOS tones measured, Reflection and Submarine, does (the highest was 0.93). The measured series, two runs of each sound,
are in `test/voice.series.fixture.json`. *Clear voice* is the time a stretch of speech spent at `CONV.CLEAR_PROB` or above.

- Speech begins after 250 ms, or once it holds `CLEAR_MS` (100 ms) of clear voice.
- Under 400 ms is dropped only without that much clear voice and without live words.
- Only a thanks, with less than `THANKS_CLEAR_MS` (250 ms) of clear voice, is no words at all: not shown, not sent, no row.
- The button counts for a turn with `CLEAR_MS` of clear voice; other words after it are judged like any others. A tap on Send now always counts.
- A lone "Ya." over a playing reply is only checked for "stop" and is not sent, because people say it while listening.
- When the detector does not run, clear voice is unknown and all of this is as it was before.

## Privacy
A voice print is personal data. It exists only in the open page, for as long as the conversation runs: no file, no log, no sync.
Recordings are not kept.
