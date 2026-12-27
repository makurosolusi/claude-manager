# Dictation: what to do with Claude Code's voice input (T-2018)

Decision note, 2026-12-27. Sources: `claude-code-voice-t2018.md`, `dictation-options-t2018.md`, and the checks below.

## Answer

Don't build on Claude Code's own dictation now. Improve ours: pick a better engine with the key already in place, and
look at a live engine only if that is not enough.

## Why not Claude Code's voice

- There is no supported way in. `/voice` exists only in the terminal and the VS Code extension; `claude --help` 2.1.345
  has no audio option; the request for one (anthropics/claude-code #120464) is open without an answer.
- Calling its private voice service with the login token is ruled out: Anthropic's legal page says developers may not
  "collect, store, or intermediate Claude.ai credentials or session tokens".
- Driving a hidden terminal and reading its screen works in one small project (agent-huddle), but it is neither allowed
  nor banned by name, its own author lists macOS as out of scope, it kept about 200 MB open, it broke in test runs, and a phone
  needs a second hidden session with a fake microphone.

Look again when #120464 gets an answer.

## What we have

- Final text: OpenRouter `openai/whisper-large-v3-turbo`; median 0.8 s per clip (273 clips).
- Live words: the browser's own speech recognition.
- Live transcription is already built for OpenAI and for an OpenAI-style server (`src/speech/speech.live.ts`); it needs an
  OpenAI key.
- OpenRouter's public list now has about 40 transcription models, reachable with the key already saved. USD per hour, from its price per
  second: Whisper turbo is the cheapest group; ElevenLabs Scribe v3 0.20; OpenAI gpt-transcribe 0.27.
- Settings > Voice can record one clip and send the same clip to a second model.

## Not measured

Accuracy on Indonesian mixed with programming terms. A scripted comparison with synthetic speech was prepared but not
run: using the saved speech key from a script was refused as an owner-only step.

## Next, in order

1. The owner compares gpt-transcribe and Scribe v3 with Whisper on his own voice in Settings > Voice.
2. Send project words (names, tools) as hints where the model takes them. Nothing is sent today.
3. If live words matter more: a live engine. Soniox (0.12/hour, lists Indonesian) or Gemini live transcription (`id-ID`,
   up to 1,000 custom terms). Both need a new key and a new adapter.
