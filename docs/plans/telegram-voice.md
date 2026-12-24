# Voice replies in Telegram

Owner order, 2026-12-24: "aku ingin mengembangkannya lagi jadi bisa mengirim suara dan sebaliknya melalui telegram", then "ya" to:
answer by voice only when he speaks (the text always comes along), a Listen button under long messages, automatic reports stay text.

This replaces the rule of 2026-12-21 "speech never goes to Telegram" (`4f7f8304`). Unasked spoken updates to Telegram stay removed.

## What he gets

| He does | He gets |
|---|---|
| Sends a voice note | The text answer as today, then a short voice note as a reply to it |
| Types | Text only |
| Gets a long answer or report (over 400 readable characters) | A "Dengarkan" / "Listen" button under its last part; a press sends the whole text as one voice note |
| Asks the manager to read something aloud there | The `speak` tool sends a voice note |
| Gets an approval or a question | Buttons and text, never voice |

Nothing to set up: no new setting, independent of `voice.enabled` (that one is about sound on a computer).

## Rules

1. **Text first, always.** The voice note is made only after Telegram accepted the text. A failure, a slow provider, a restart or a reached cost cap loses the sound, never the text.
2. **Only his own voice note** switches a turn to voice: not forwarded audio, not typed words, not a turn the manager starts by itself.
3. **Short.** The spoken form is the readable answer without tables, code, links, paths, ids and headings. Up to about 500 characters, cut at a sentence end; when cut it ends with "Selengkapnya ada di teksnya." / "The rest is in the text." and the text carries the Listen button. No model call is made for this.
4. **Listen** reads the whole cleaned text, at most 4000 characters. One press, one note. When it fails he is told why in the button's answer and may press again; after success the button goes away.
5. **Cost.** The existing speaking chain is used (his saved key, its health and its usage rows). Speaking has no cost cap of its own today, so notes add one: once this month's speech cost reached `speech.monthlyCapUsd`, only the machine's own voice makes them; and the machine's own voice when no provider can. No new provider, no new key.
6. **Secrets.** The text is masked before it is spoken, stored in a button, or sent.
7. **Quiet hours and sleep** don't hold back an answer to his own voice note or press; it is sent silently in quiet hours like the text.
8. **Visible.** Telegram shows "recording voice" while a note is made; the note is in the dashboard's Telegram history.

## Audio

Telegram's `sendVoice` takes OGG/Opus, MP3 and M4A. MP3 goes as it is. WAV (the Mac's own voice, some provider models) becomes M4A with `/usr/bin/afconvert`, which every Mac has; elsewhere `ffmpeg` when present. With neither, there is no note and the reason is logged (and shown on a Listen press).

## Build

- `src/telegram/telegram.voice.reply.ts` (new): the spoken form, the pending spoken answers (by the outbox dedupe key), making and sending a note, the Listen press.
- `src/telegram/telegram.voice.audio.ts` (new): container check and WAV to M4A.
- `telegram.outbox.ts`: `sendVoice` upload with `reply_parameters`. `telegram.callbacks.ts` / contracts: action `voice.listen`, its target is the cleaned, masked text, kept 7 days.
- `telegram.inbound.ts`: a note he spoke marks its delivery as spoken, also for the quick answers given without the manager. `telegram.relay.ts`: the track carries `spoken`; the answer is pushed with a dedupe key and the button.
- `telegram.host.ts`: when the outbox reports a spoken answer as sent, make the note.
- `voice.host.ts` / `host.voice.ts` / `host.wiring.ts`: one method that turns text into audio through the existing chain. `voice.explicit.ts`: `speak` from a Telegram conversation sends a note; voice samples stay in the dashboard.
- Docs, tool text and settings words that say "Telegram stays text".
