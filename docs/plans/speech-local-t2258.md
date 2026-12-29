# Speech on this computer (T-2258 listening, T-2260 speaking)

29 December 2026. Written by the manager after trying both engines on this iMac (M1, 8 GB). The owner's orders:

- T-2258: study tinyasr and let it replace the default speech to text; the small model is downloaded when it is needed, or put in the release.
- T-2260: Supertonic 3 (Indonesian, through sherpa-onnx) becomes the default text to speech: light and natural.

## What it becomes

Voice works with no key, no account and no cost, on macOS, Linux and Windows. The first time voice is used the app fetches
what it needs by itself (34 MB to listen, 155 MB to speak), shows how far it is, and from then on listens and speaks on this
computer, also without internet. A key somebody already chose stays in charge until he picks "This computer".

## What was tried (all on this Mac, load about 5)

| | Result |
|---|---|
| Listening, 94 real Indonesian clips (FLEURS) | 5.4 % of words wrong at beam 4, 5.9 % at beam 1 |
| Listening, speed of its WebAssembly in Bun, one thread | 15 times real time at beam 4, 18 at beam 1; loads in 0.12 s; 150 to 200 MB |
| Indonesian mixed with English words | almost all right; names of tools sometimes spelled as they sound |
| Whole English sentences on the Indonesian model | 3 of 4 right, once an empty answer; the English model wrote all 4 |
| Speaking, 2 threads, 5 steps | loads in 0.34 s; 2 s of speech in 0.34 s, 7.7 s in 1.05 s; about 250 MB |
| Speaking from inside a `bun build --compile` program | works: `process.dlopen` of the npm addon, libraries beside it |
| Decoding what a browser or Telegram records | WebM and Ogg (Opus) in 10 to 40 ms with two small packages, no ffmpeg |

Dictation before and after step #471, in seconds from the last sound to the text. Old and new code in turns on this Mac, on
2026-12-30, while other work ran on it, so single numbers swing a lot. "Cold": no engine ran when the mic was pressed.

| Clip | Load | Code | Sent, cold | Sent, warm | Live words, cold | Live words, warm |
|---|---|---|---|---|---|---|
| 4.9 s, good files without a note, 1 run | 9 | before | 9.60 | 0.70 | 0.60 | 0.75 |
| 4.9 s, middle of 3 runs | 9 to 11 | before | 1.31 | 0.77 | 0.76 | 0.74 |
| 4.9 s, middle of 3 runs | 9 to 11 | after | 1.20 | 0.88 | 0.75 | 0.75 |
| 4.9 s, middle of 3 runs | 3 to 7 | before | 0.64 | 0.38 | 0.40 | 0.35 |
| 4.9 s, middle of 3 runs | 3 to 7 | after | 0.70 | 0.38 | 0.36 | 0.35 |
| 20 s, 1 run | 9 to 11 | before | 2.74 | 3.71 | 2.21 | 3.21 |
| 20 s, 1 run | 9 to 11 | after | 2.00 | 2.13 | 4.18 | 0.85 |
| 20 s, 1 run | 3 to 7 | before | 1.92 | 5.63 | 0.88 | 0.75 |
| 20 s, 1 run | 3 to 7 | after | 1.51 | 1.99 | 0.74 | 0.76 |

The large gain is the first row: all "after" runs had files without notes too, and nothing was fetched. Otherwise the engine is as quick as before; what changed is
that live words are asked first. `scripts/speech.local.live.ts --table` measures the code it stands in.

## Shape

One new provider, `local`, shown as **This computer**. Everything that listens or speaks today already talks to a provider
through an address of the OpenAI kind, so `local` is one too: a small speech server of our own.

```
dashboard, Telegram, notes, conversation
        |  transcribe / speakChain / live words  (unchanged)
        v
speechFetch  -- any other address --> the provider, as today
        |  LOCAL_BASE
        v
engine process (this same program, `claude-manager speech-engine`)   127.0.0.1, random port, random token
   /v1/audio/transcriptions   tinyasr (WebAssembly)
   /v1/audio/speech           Supertonic 3 (sherpa-onnx addon)
   /v1/models, /v1/audio/speech/models
   /v1/realtime               live words, OpenAI's messages
   /v1/warm                   loads a language's model ahead
```

Why its own process: a fault or the memory of a native library never touches the host; it is gone when nobody speaks.

### Decided

1. **Address.** `LOCAL_BASE = "http://127.0.0.1/claude-manager-speech/v1"` is a constant that is never really called.
   `speechFetch(input, init)` sees it, makes sure the engine runs, and sends the request to `127.0.0.1:<port>` with the engine's
   token. Every other address goes to `fetch` untouched. It is the default wherever a speech call says `o.fetch ?? fetch` today.
   The provider's key is `NO_KEY`, so health and ranking keep one fingerprint across restarts of the engine.
2. **Start and stop.** The first call starts it; two calls at once start one (lock file). It writes `<appDir>/speech/local/engine.json`
   (`{pid, port, token, version, at}`, mode 0600) when it listens; anyone who finds a living one with the right version uses it.
   No answer within 5 s: one restart, then a plain failure of class `network`, and the next provider takes over. It ends itself
   after 3 minutes without a call or an open socket, and when its parent's app version changes. It never listens on anything but 127.0.0.1.
3. **Files.** `<appDir>/speech/local/files/<sha256 first 16>-<name>`, from pinned addresses with a pinned size and sha256
   (table below). A download goes to a temp file beside it, resumes with a range request, is checked, unpacked when it is
   `.gz`/`.tgz`, then renamed. A wrong sum is thrown away and fetched once more. Old pins are removed after a new set is complete.
   A file that is here is known by its pin alone: a `.gz` is pinned as it comes and as it is unpacked. There are no notes beside the
   files; one that is missing once made the engine throw away 33 MB of good files and fetch them again while the owner waited (T-2258).
   Fewer than 1 GB free on the disk: nothing is fetched and the page says so.
4. **When it downloads.** Never at install. Listening files the moment a microphone is pressed or at the first voice note, speaking files at
   the first spoken answer or when the owner opens the voices of "This computer"; and once in the background after an update when
   voice was used in the last 30 days (the usage ledger knows). While it downloads, a provider with a key does the work. When
   nobody else can, the request waits for the files as long as they move, up to 120 s, and the page shows the progress instead of a spinner.
5. **Languages.** Listening: Indonesian and Malay on `id-ms`, English, Spanish, Italian and Portuguese on `en-es-it-pt`; any other
   language skips `local`, as a provider without a model does today. For an Indonesian owner the second model is fetched after
   the first: when the first hears speech (Silero says so) but writes nothing, the second is asked. Speaking: the languages the
   model lists; any other skips `local`.
6. **Words of ours.** The request's `prompt` field, when present, becomes tinyasr's context at its default score (higher scores
   distort: measured). First list: names of the project's managers and tools, at most 60 words.
7. **Beam 4, one thread.** A clip is pushed in parts of one second with a breath between them, so speaking and the health check are answered meanwhile.
8. **Sound.** Listening takes WAV, WebM and Ogg by itself; m4a and mp3 through `afconvert` on a Mac, else `ffmpeg` when it is there,
   else 415, and the next provider is asked. Speaking answers WAV, 16 bit, 44.1 kHz, mono, one sentence after another as it is made.
9. **Voices.** F1 to F5 and M1 to M5. `voice.voice` counts when it is one of them, else F1. Speed from the app's own setting.
10. **Order.** `local` is first in the default lists of both roles and free in the ranking. A saved `speech.primary` or an own order
    ("My order") keeps ruling: nobody's voice changes behind his back. The Voice page offers "Use this computer" in one click.
11. **Live words.** `speech.live` gets the value `local`. Unset, it means `local` once the listening files are there, else the browser as today. No cost, so no cap.
12. **Costs and records.** Usage rows are written with `usd: 0`. Text and sound never go to a log; the engine writes no files.
13. **Machines it can't run on** (Linux with musl, an old CPU, 32 bit): `local` is not offered, everything stays as it is today.
14. **Ready when he stops talking.** The page calls `POST /api/speech/warm` when a microphone is pressed, before the permission
    question, and when Try it opens on listening with this computer. Owner only, empty JSON body, answers at once with `{ state }`:
    `warming` (the engine starts and loads the owner's language), `fetching` (the files come first, in the background) or `off`
    (this computer doesn't hear his language). A failure is a line in the log, never one on the page. Behind it the engine has
    `POST /v1/warm` `{ language }`: it answers when the model is loaded, keeps it as a finished recording does (60 s without use),
    shares it with a recording under way, and fetches nothing (503 when files are missing).
15. **After Stop** the page asks for the live words first. The clip is decoded and cut only when it must be sent, or when somebody
    wants to hear it with another model.
16. **Try it on this computer** takes the same road as the chat's mic: up to 30 s, Stop with the time, the words in the card as they
    come, and the time from Stop to the text. When this computer doesn't write the live words, the clip is sent after Stop.

### Files that are fetched

Listening, from `https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/`:

| File | Bytes | sha256 |
|---|---|---|
| web/tinyasr-relaxed.wasm | 881,201 | 02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d |
| models/id-ms.tzf.gz | 31,307,751 | 6182c427226c7ac59e92690fb86cde8414eba8ecb41af1d048bfb19d0e552756 |
| models/en-es-it-pt.tzf.gz | 32,201,841 | 7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20 |
| models/silero_vad.onnx.gz | 1,936,861 | 4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13 |

The three `.gz` files unpacked (computed from the pinned downloads; the full sums are in `local.pins.ts`): id-ms.tzf 37,020,915 `6cf71c6d…`,
en-es-it-pt.tzf 36,923,569 `93d31b58…`, silero_vad.onnx 2,204,103 `f6f4407b…`.

Speaking, from `https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/`:

| File | Bytes | sha256 |
|---|---|---|
| duration_predictor.int8.onnx | 3,700,147 | c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db |
| text_encoder.int8.onnx | 36,416,150 | c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff |
| vector_estimator.int8.onnx | 78,400,833 | 20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd |
| vocoder.int8.onnx | 25,991,073 | e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152 |
| unicode_indexer.bin | 262,144 | 8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30 |
| voice.bin | 517,168 | 67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8 |
| tts.json | 8,253 | 42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09 |

The engine of the voice, from npm, version 2.0.4: `https://registry.npmjs.org/sherpa-onnx-<p>/-/sherpa-onnx-<p>-2.0.4.tgz`, checked by
npm's own sha512 (base64). Only `sherpa-onnx.node` and the libraries beside it are unpacked.

| `<p>` | sha512 |
|---|---|
| darwin-arm64 | s4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q== |
| darwin-x64 | 5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q== |
| linux-x64 | jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ== |
| linux-arm64 | iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA== |
| win-x64 | Lf1A2KpglbuiGpGDZYmZmsCmo52VzpKJD/3UU2ZGbva1vx2SdrOy6regSTJEJ5+qLS+eyJTYZ6O78gwWNFPR3g== |
| win-arm64 | kYLuNMj2Gl+smZhqwrxeVa1t+TyM4Q/flcQ05aAWgt9xZp82augzRZCOozrROZ+Ez/z4teI1d92KmNp5tB/lww== |

A copy of all of them goes into our own release when we release, as a second address: his words were "downloaded or put in the
release". The first address stays the makers' own.

### Licences

- The app stays MIT. No file of either project goes into our repository.
- tinyasr's code and models are GPL-3.0-or-later (with an app store exception). They are fetched and run by a separate process.
  When our release carries a copy, the licence text and the link to the exact source commit go beside it.
- sherpa-onnx is Apache-2.0. The Supertonic 3 model is under BigScience OpenRAIL-M: free, also for work, with a list of
  forbidden uses (deceiving people, imitating someone without his yes). The Voice page's "About these voices" names both.
- mediabunny is MPL-2.0 (used unchanged), opus-decoder MIT.

## Pieces

| | Piece | Files | Needs |
|---|---|---|---|
| A | The engine listens: files, download, decoding, tinyasr, the server, start and stop | `src/speech/local/{local.pins,local.files,local.decode,local.asr,local.server,local.run}.ts`, `src/commands/speech.engine.command.ts`, one line in `src/cli.ts`, `package.json` (two packages) | |
| B | The engine speaks: the addon, WAV, the voices | `src/speech/local/{local.tts,local.wav}.ts`, a route in `local.server.ts` | A |
| C | The provider `local` in the app: catalogue, order, ranking, health, view, downloads in the background, Telegram, notes | `src/speech/speech.*.ts`, `src/host/host.voice.ts`, `src/server/speech.*.ts`, `src/notes/notes.rec.text.ts`, `src/telegram/telegram.listen.ts` | A |
| D | Live words from the engine | `local.live.ts`, `speech.live*.ts`, `src/server/speech.live.ts` | A, C |
| E | The Voice page: "This computer" first, its state and progress, voices to hear, one click to use it | `src/web/components/{speech,voice}.*`, `src/web/lib/speech.*` | C |
| F | Words: docs, guide, licences, `changes/` | `docs/**`, `src/guide/**`, `changes/**` | E |

Tests never fetch a real model: a small made-up server gives small made-up files, and the recogniser and the voice are stood in
for behind one interface each. `scripts/speech.local.check.ts` runs the real ones by hand on a machine and prints the table above.

## Done when

1. A fresh app folder with no keys: hold the microphone, speak Indonesian, and the words appear; a spoken answer is heard. Nothing was set up, and the page said what it was fetching and how far it was.
2. The same on Linux and Windows in CI for the parts that need no sound card: fetch, listen to a clip, speak a sentence, listen to it again and find the same words.
3. A second spoken sentence starts within 1 s of the text on this Mac; a 5 s clip is written within 1 s.
4. Nobody speaks for 3 minutes: the process is gone and its memory with it.
5. Pull the network cable after the first use: everything still works.
6. An owner who had chosen OpenRouter still uses OpenRouter, and sees "Use this computer" in one click.
7. Malik's own voice: he says ten sentences as he always does, and we count the wrong words next to what he uses today.

## Later, by numbers

Opus instead of WAV for a phone on a slow line; tinyasr's punctuation model; a language guess (tinylid) for owners who switch
languages all day; the threaded build when a long recording takes too long.
