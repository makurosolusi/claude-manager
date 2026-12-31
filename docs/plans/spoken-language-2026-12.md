# The spoken language of a reply (T-2580)

## What went wrong
Hours and numbers in an Indonesian reply were read in English ("pukul 10.00" as "ten o'clock"), after the spoken words of T-2560
were installed. The words were not at fault: the reply was handed to them as English.

- `textLang` (src/voice/voice.host.ts) ignores a set `ownerLanguage` of `id` or `en` and guesses from the text.
- The guess (`plainLang`, src/voice/voice.plain.ts) knows 14 Indonesian words; a text without one of them is English.
- The reply stream asks once per message, with its first chunk of about 12 characters, and keeps the answer for the whole message.

"Dugaan Anda benar, Malik." holds none of the 14 words, so the whole message became English: numbers, hours, letters, and the
engine's own pronunciation. Measured on 2,302 Indonesian replies of one chat: 602 (26%) began with a sentence taken for English.
That also explains most "strange spelling" complaints before T-2560.

## Ways looked at
1. **A longer word list only.** Fewer misses, same fault: a short first sentence can always miss the list.
2. **A language-detection library.** Weak on sentences of three words, which is what decides here; one more dependency.
3. **Start from what is known, and leave it only on clear evidence (chosen).** Managers are told to write in the owner's language, so
   that is the language of a reply. A sentence that is clearly in the other language is read in that one, and only that sentence.

## Rule
One function decides, for everything that is spoken:
- Text in quotes, code and names of keys counts for neither side.
- More Indonesian than English common words, at least one: Indonesian. More English than Indonesian ones, at least two: English.
- Otherwise the language does not change: that of the sentence before, and at the start the owner's.
- Asked again for every chunk of a reply, not once per message.
- `voice.lang` and an `ownerLanguage` other than these two win as before.

## Proof
- The replies above, chunk by chunk: how many get the wrong language (target: none seen), and whether any digit or sign is left.
- English texts still come out as English.
- The same sentences made by the local voice and written down again by the local listener.
