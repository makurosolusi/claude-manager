# Can the page recognise its own voice by comparing sound with sound? (T-2593, trial 2026-12-31)

**Verdict: no.** With at most 1 % of people marked, the comparison finds 57.5 % of what the echo canceller leaves (needed: 95 %; under 85 % ends the trial).
Even with the threshold chosen on the reported half itself it would reach only 79.0 %. No product code was changed.

If people who are more than 6 dB quieter than the leftover are not counted, it finds 91.9 % at 0.8 % of the remaining people. That still misses 95 %.
This split was added after looking at the choosing half, so it is a hint and not the result.

## Table (the half that did not choose the threshold)

"Strict": every person counts. "Loose": the threshold was chosen without the people more than 6 dB under the leftover. Timing rule: speech wholly inside the reply plus 0.5 s is its own.

| Set | Pieces | Strict | Loose | Timing rule |
|---|---|---|---|---|
| A echo, canceller off | 3969 | 95.4 % | 99.9 % | 96.4 % |
| A 0.5 s / 1 s | 848 / 880 | 98.6 / 95.9 % | 100 / 100 % | 98.9 / 99.0 % |
| A whole replies | 220 | 93.6 % | 100 % | 85.9 % |
| B left by the canceller | 800 | **57.5 %** | **91.9 %** | 96.6 % |
| B 0.5 s / 1 s | 66 / 134 | 75.8 / 62.7 % | 89.4 / 92.5 % | 100 / 98.5 % |
| B 1.5 s / 2 s | 198 / 232 | 57.1 / 53.4 % | 90.9 / 93.5 % | 98.5 / 97.8 % |
| B whole replies | 83 | 50.6 % | 91.6 % | 80.7 % |
| B sounding after the reply's end | 223 | 50.7 % | 90.1 % | 87.9 % |
| C person alone after the reply | 40 | 0 | 0 | 0 |
| D person over the reply | 77 | 1 (1.3 %) | 1 (1.3 %) | 11.7 % |
| E repeats the reply's words (engine voices) | 57 | 0 | 0 | 10.5 % |
| F short words, 0.3-0.8 s | 91 | 2 (2.2 %) | 4 (4.4 %) | **51.6 %** |
| All people, C-F | 265 | 3 (1.1 %, up to 3.3 %) | 5 (1.9 %, up to 4.3 %) | 23.4 % |
| D cut to 0.5 and 1 s, person not buried | 220 | 4 (1.8 %) | 9 (4.1 %) | 63.2 % |
| Canceller off, person over the full echo | 166 | 30 (18.1 %) | 53 (31.9 %) | 56.6 % |

"Up to" is the upper end of the 95 % range. With 265 turns, 1 % cannot be told apart from 3 %.

## Cases

1. Leftover of 1 s near the reply's end: 8 of 15 marked (loose 11). A piece that begins 0.2 s after the end and lasts 1 s needs a delay over 0.6 s: 0 of 18. With delays to 1.5 s: 7 of 18 (loose 12).
2. "Ya", "stop" and other engine words over the reply: 0 of 4 marked. Set F is the larger test of this.
3. Leftover and person in one recording, judged moment by moment: where the leftover is 6 dB louder 78.2 % is marked (loose 83.3 %); where the person is 6 dB louder 2.6 % (2.7 %), so about 97 % of the person stays.
4. Nothing played in the last 5 s: no answer, never marked, about 0.1 ms.
5. Reply cut in the middle: 52 of 56 pieces from before the cut marked (loose 56); of the part never played 0 of 56.

## Method in ten lines

1. 20 replies (engine voices F2, M2) went through a simulated 64 kbit/s loopback, a bent loudspeaker, a room, a delay of 20-200 ms, clock drift and room noise.
2. Set B is what WebRTC's canceller (AEC3, from the `livekit` Python package, with noise suppression) leaves of it.
3. People: 87 recordings of 47 speakers (openslr 41 and 44) after and over the replies; engine voices for E and for part of F.
4. Only pieces in which the page's own voice detector (Silero, 0.5) hears a voice count: 12064 of 18690.
5. Reference: the reply as played, with a room tail of 1.5 dB per 10 ms. Best delay from 0-0.6 s; a second one is allowed when the sound jumps.
6. Three measures per 10 ms, 156 Hz to 5 kHz: share of the energy explained by the reference (170 ms), overtones alike, bands moving together (330 ms).
7. The least explained stretch of voice decides; if it reaches the limit, the piece is the page's own.
8. Strict: 0.6 x share + 0.4 x overtones, stretch 256 ms, limit 50 of 100.
9. Loose: 0.2 x share + 0.6 x overtones + 0.2 x bands, stretch 768 ms, limit 49, moments 20 dB under the loudest ignored.
10. Odd sentences with half of the speakers and voices F4, M1, F5 chose; even sentences with the other speakers and F1, M3, F3 are reported, measured once.

## Why it fails

- A quiet person under a louder leftover looks like the leftover. Keeping those people out of the marks costs a third of the leftovers.
- The canceller bends what it leaves, so the likeness to the reply drops from 95-99 % found (A) to 58-92 % (B).
- With the canceller off, 18-32 % of the people who talk over the reply are marked, so switching it off is no way out.
- The timing rule finds more leftovers but blocks half of the short words, which is exactly "ya" and "stop".

## What the builder must know

- Reference: the samples of `playClip` (`src/web/lib/conversation.play.ts:17-69`) from offset `base`, placed at `t0`, times the gain, cut where the source was stopped. Not the text, not the whole clip.
- Delay: 0-0.6 s covers the path, but a leftover that starts later than the reply's last 0.6 s is not found.
- Cost: 8.5 ms for 1 s of recording (95 % under 10 ms), plain TypeScript, one core of this Mac. Phones were not measured.
- A settled canceller left nothing the detector hears (0 of 30 second replies with nothing moved; that is up to 11 %). Leftovers came from a new canceller, a strongly bent loudspeaker, a moved screen or a delay jump.
  Keeping one canceller alive between replies may therefore remove much of the problem; this was not tried.

## What this does not show

- No real room: every echo is simulated, so whether the measures hold on a real loudspeaker and microphone is open. Chrome's own canceller may also differ from this build.
- How often leftovers happen: such scenes were made on purpose, so 57.5 % is a share of the hard cases and not of all replies.
- Many pieces of B come from the same 84 scenes, so its range is wider than 800 pieces suggest. Voice M2 comes from 12 scenes.
- Real Indonesian speakers: the people speak Javanese and Sundanese; short words are cuts of those plus engine words. 44 of the 135 short-word scenes were not heard by the detector and are not counted.
- People repeating a reply in their own voice: E uses other engine voices only.

Run again: `bun /tmp/claude/v2593b/run.ts` (needs the clips in that folder, which are not in the repository).
