# A lone thanks is not something he said (T-2593)

The recogniser writes "Terima kasih." when it does not understand a sound. Measured on about 3,400 recordings: of 35 sounds that became
text, 30 were nothing but a thanks; of 26 recordings of people that became only a thanks, 4 had really said it. Coughs and laughs hold
more than 250 ms of clear voice, so today's rule (`phantomThanks`) lets them through.

**Rule:** in the spoken conversation a text that is nothing but a thanks counts as not understood. Nothing is sent, no row waits, a paused
reply plays on, the page keeps listening. The price: saying only "thank you" gets no answer, unless he sends it by hand.

## Decided

- New pure `loneThanks(text)`, exported from `src/speech/speech.clean.ts` next to `onlyThanks`, on the same `bare`/`whole` helpers. True
  when the whole text is one or more of: the THANKS words, the thanks sign-offs ("terima kasih telah/sudah menonton/menyaksikan", "thanks
  for watching", "thank you for watching"). A short answer next to it ("Oke, terima kasih.") makes it false: that may answer a question, and
  no sound was ever written that way. A bare "Terima" is false too: he may answer "Terima atau tolak?" with it, and losing that costs more
  than the rare noise written so. Reuse the existing strings, don't copy them.
- `phantomThanks(text, clear, byHand = false)` is true when (not `byHand` and `loneThanks(text)`) or when today's 250 ms rule holds. So
  today's rule stays for a thanks with an answer, and for words he sent by hand.
- `clear === null` (the voice model did not run) makes no difference for a lone thanks: dropped too.
- By hand = Send now, or letting go of the held key (`byHand`, `tapped`, `holding` in `conversation.loop.ts`). Pass it in `liveNow` (while
  `holding`), at `sure`, and at both calls in the "A thanks nobody said" line. A press on the Conversation button before the turn
  (`pressed`) is not by hand.
- No note, no sound, no text on screen when it is dropped.
- The comments at `phantomThanks` and `THANKS_CLEAR_MS` say the new rule and its reason in one or two lines.
- `cleanTranscript` stays as it is: the mic button and Telegram keep their rules.

## Cases

1. "Terima kasih." with 900 ms of clear voice, listening → nothing sent, no row, nothing on the live line, listening again
2. "Terima kasih. Terima kasih.", "Terima kasih telah menonton!", "Thank you." → same as 1
3. "Oke, terima kasih." with 900 ms of clear voice → sent, as today
4. "Terima kasih, buka Safari." and "Buka Safari. Terima kasih." → sent, as today
5. "Terima kasih." with 900 ms of clear voice while a reply is paused by it → the reply plays on, nothing sent, no interrupt mark
6. "Terima kasih." with 900 ms of clear voice ended with Send now, and the same by letting go of the held key → sent once
7. "Terima kasih." from a tone (no clear voice) with Send now → nothing sent, as today
8. Live words "Buka Safari", final text "Terima kasih." → "Buka Safari" is sent, as today
9. The voice model not running (`clear` null), "Terima kasih." → nothing sent
10. First turn: a 900 ms clear sound written "Terima kasih."; then his own sentence with a different voice print → his sentence is sent, not
    held: the dropped sound never became his voice sample
11. `loneThanks`: "" → false; "Terima." → false (sent, as today); "Terima paketnya" → false; "Terima kasih banyak ya" → false; "TERIMA KASIH…" → true

## Tests that state the old rule

In `test/conversation.clear.test.ts`: the `word1` rows of the WORDS table, "a thanks spoken over it goes out", "case 5", "a thanks kept off
the screen shows once enough clear voice came with it", and lines 51 and 76. Change them to the new rule, or give them other words where
they test something else. No case is deleted without a replacement.
