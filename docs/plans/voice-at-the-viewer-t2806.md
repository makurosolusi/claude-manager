# Answers sound at the computer he watches from (T-2806)

2 Jan 2027. Replaces the line that told him to open a dashboard on his own computer.

His words: "dari tadi aku menyalakan pembaca namun anehnya tidak ada yang dibacakan dan tidak ada suara yang keluar" and
"kamu tidak perlu menyuruhku mengerjakan sesuatu untukmu".

## What happens today

He sits at his laptop and watches the office Mac's screen (Apple Screen Sharing). The dashboard page is open in a browser **on the office
Mac**. Screen Sharing carries no sound. Measured on 2 Jan 14:43: one connection to port 5900 from his laptop's address, the only page
open is on the office Mac itself. The answers sound in an empty room, and the page tells him to open another page elsewhere. That is work
for him, and he has refused it.

## The idea

His laptop runs claude-manager too, and holds a line to this Mac all day (`nodes outbox --follow`, over ssh, both directions, since 12:20
that day). The laptop plays the answer. He does nothing and sets nothing.

```
host here makes the clip → dashboard here decides who reads (voice.relay.ts) → host here → follow process → ssh → host on the laptop → its speakers
                                     ↑ started / ended ←────────────────────────────────────────────────────────┘
```

Word used below: **ears** = the linked computer that watches this screen and can play.

## Choices made

1. **Who the ears are is proven by the laptop.** While this screen is watched (`voice.viewed.ts`) and a page here has voice on, this Mac asks
   over the line `{ ears: { ask: true } }`, at once and then every 60 s. The laptop looks at its own established connections to a Screen
   Sharing port (foreign address ends in `.5900`) and answers with those addresses: `{ ears: { screens: ["100.64.0.8"] } }`. This Mac takes
   it as ears only when one of them is its own address (`addressBook`, `src/server/own.computer.ts`). So it also holds when ssh and Screen
   Sharing use different networks, and with two laptops the right one plays. No answer (an older version, no macOS): no ears, all as today.
   An answer counts for 150 s and ends at once when this screen is no longer watched or the line closes.
2. **The line is the one of the Messages card** (`LinkFrame`, `messages.apps.ts`; `nodes.follow.link.ts`, `nodes.supervisor.ts`,
   `messages.link.ts`). New keys beside `watch` and `badges`; an older side ignores them, so either computer may be updated first. Voice
   frames are never merged or dropped for a newer one: they wait in order (`watch`/`badges` keep "newest wins"). Both directions use the
   same code: it also works when he sits at the office Mac and watches the laptop.
3. **The ears are one more page for the relay**, not a second rule book. An adapter on the dashboard server joins `createVoiceRelay` as a
   page and speaks its protocol (`vpage`, `vask`, `vclip`, `vbye`), so one voice at a time, the lease, stop, mute and coming back stay as
   they are. `RANK`: talks, plays, **ears**, unheard, silent, off. So a dashboard page he has open on the laptop still goes first, and the
   ears go before a page he cannot hear. The ears are `on` only while an unheard page here has voice on: that page's switch is his wish.
   No page here with voice on → nothing goes over the line.
4. **Sound data.** A clip is a WAV of about 88 KB per second of speech. On a Mac it is made small first (`/usr/bin/afconvert`, AAC in m4a,
   about 64 kbit/s; when that fails or is missing, the WAV as it is). It goes as base64 in parts of at most 600,000 characters, in order,
   so a line stays under `LINE_MAX_BYTES`. Nothing of the text goes along; neither side logs it.
5. **The laptop plays with what it already has** (`play` of `sounds.play.ts` through its voice engine, in the same queue as its own
   speech, so two voices never overlap there; its `soundVolume`). It answers `started` and `ended` for each clip, or `no` with a reason
   word: `recording` (a recording runs there), `talking` (a conversation or dictation page is open there: the microphone would hear it),
   `player` (nothing there can play). It refuses everything unless it is itself watching a screen at that moment (same look as in 1),
   clips over 4 MB, files that do not start like WAV, MP3 or M4A, and more than 20 waiting clips.
6. **When it does not work it falls back by itself.** No `started` within 4 s, a `no`, or a closed line: the ears are off for 60 s and the
   clip goes to the page, as today. A clip is never read twice from the start in both places: what was `started` counts as read there.
7. **Stop, pause, mute and the next message work from the page he looks at.** The chip in the message box (name, pause, stop) shows while the
   ears speak, just as when the page itself speaks, and its buttons act on the ears. Stop: the laptop is silent within half a second. Pause:
   the clip that plays ends at once; going on plays that clip again from its start. Voice off on the page: the ears stop.
   The quick key for "stop speaking" does the same as it does today for another page (`setSpeechElsewhere`).
8. **What he reads.** While the ears speak the chip's label ends with the computer's name: "Amel sedang berbicara di malik-dev" / "Amel is
   speaking on malik-dev". No line over the box then. Without ears the line states a fact and asks nothing:
   id "Suaranya keluar di Mac ini. Berbagi layar tidak membawa suara." / en "This plays on this Mac. Screen sharing carries no sound."
   It can be dismissed as now. The name is the one the nodes list or role.json has; at most 40 characters.

## Not in this step

- A computer without claude-manager (a phone, a borrowed laptop) gets no sound this way. The line says the fact.
- Other screen sharing programs (RustDesk, AnyDesk, Jump): they carry sound or have other ports.
- No setting. The page's own voice switch is the switch.

## Files

Own: new `src/voice/voice.ears.ts` (host: who the ears are, clips out, clips in and played), new `src/server/voice.ears.page.ts` (the
adapter), `src/voice/voice.viewed.ts` (also the screens this computer watches), `src/messages/messages.{apps,link}.ts`,
`src/nodes/nodes.{follow,follow.link,supervisor}.ts`, `src/host/host.{verbs.types,event.types,dispatch,voice}.ts`, the one place in the host
that builds the hub, `src/server/voice.{relay,turns}.ts`, `src/server/managers.{hub,ws,types}.ts`, `src/web/lib/voice.{unheard,told,stop}.ts`,
`src/web/components/speech.{chip,controls,buttons}.tsx`, `changes/voice-where-you-are.fixed.md`, `docs/configuration.md` (the paragraph on
where answers sound), tests `test/voice.ears*.test.ts` and the ones of the changed files.

## How it is proven

1. Unit: the relay with an ears page (rank, fallback, stop, pause, voice off, two laptops, older laptop that never answers).
2. Two computers joined inside one test by lines that carry JSON as the real one does, with a player that only says what it was told: each clip
   once and in order, stop, pause, a break in the middle, an old version, a hostile line. Making a 5 s clip small takes 30 ms (441 KB → 44 KB).
   Two real hosts on one Mac were not tried: that needs device keys, which only the owner makes.
3. His own two computers, after both have the release: the log of this Mac says "played at <name>" without him doing anything.
