STATUS: BLOCKED: I couldn't write `/Users/bip/Projects/claude-manager/docs/research/speech-providers.md`. The Write tool isn't available to me (the exact error was "No such tool available: Write"), and I have no other way to write files. The findings are below. Please save them to that file or give me a tool that can.

**Groq**
- **TTS:** only Orpheus English (voices Autumn, Diana, Hannah, Austin, Daniel, Troy; $22 per million characters) and Saudi Arabic. Indonesian is not supported.
- **TTS shape:** the endpoint is `/openai/v1/audio/speech`. Input is capped at 200 characters, and WAV is the only output. The docs say nothing about streaming. (console.groq.com/docs/text-to-speech/orpheus)
- **STT:** `whisper-large-v3-turbo` costs $0.04/h and `whisper-large-v3` costs $0.111/h. The endpoint is OpenAI-shaped. The file limit is 25 MB on free and 100 MB on dev. Pass `language=id`. (console.groq.com/docs/speech-to-text)
- **STT free tier:** 10 requests per minute, 100 per day, and 7.2K audio seconds per day, which is about 2 hours (console.groq.com/docs/rate-limits). The page gives these as Developer-plan base values, so check the console Limits page.
- **TTS free tier:** third-party blogs say 10 requests per minute and 100 per day, and that limits were cut around 2026-12-14. Treat this as low confidence.

**OpenRouter**
- It has real endpoints, not only audio chat: `/api/v1/audio/speech` and `/api/v1/audio/transcriptions`. (openrouter.ai/docs/features/multimodal/audio)
- `GET /api/v1/audio/speech/models` lists voices, which no other provider here does.
- TTS models include ElevenLabs, Gemini TTS, Voxtral, and Microsoft. ElevenLabs Flash v2.5 and Multilingual v2 cover Indonesian.
- STT models include Whisper, gpt-4o-transcribe, Deepgram Nova-3, and Scribe.
- Prices: Voxtral TTS is about $13/M characters. `whisper-large-v3-turbo` costs $0.00018/min on DeepInfra. I did not find prices for the Indonesian-capable TTS models.
- Chat audio output (`gpt-audio`) needs `stream:true` and `pcm16`. Streaming is raw by default, with an SSE option.

**Others**
- **OpenAI TTS:** `gpt-4o-mini-tts`, `tts-1`, and `tts-1-hd` shut down on 2027-01-06. `whisper-1` and `gpt-4o-transcribe` shut down on 2027-02-26. The replacement is `gpt-transcribe`. (developers.openai.com/api/docs/guides/text-to-speech)
- **OpenAI price:** `gpt-4o-transcribe` is $0.006/min.
- **ElevenLabs:** Indonesian is supported in TTS. The free plan is non-commercial.
- **Deepgram:** $200 free credit. Nova-3 supports `id`. Aura Indonesian support is unverified.
- **Google Cloud TTS:** 4M free characters per month on Standard and WaveNet, and 1M on Neural2 and Chirp 3 HD.
- **Azure:** 0.5M free characters per month for TTS and 5 hours per month for STT.
- **whisper.cpp:** runs on Apple Silicon with Metal and Core ML. Its server is "OAI-like", but the exact path is unverified.
- **macOS `say`:** the Indonesian voice is from memory, so I'd treat it as unverified.

**Web Speech API:** it is free. Chrome sends the audio to Google's servers. `id-ID` is listed, but I found no accuracy data, so test it with real Indonesian audio.

**Suggested direction:** use Groq turbo for STT with `language=id`. For TTS, use an OpenRouter or Google Indonesian-capable model, or keep nguomong.

I'm happy to write the full table with per-claim confidence once I have a way to write the file.