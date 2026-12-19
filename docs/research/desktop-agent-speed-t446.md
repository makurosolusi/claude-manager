STATUS: DONE: "Skydive" is the real product name. OpenAI built it for speed with a continuous video feed of the desktop and a rebuilt inference stack, not with faster input posting. opensky gets its speed by skipping the model: local commands, accessibility-tree matching, native CGEvent input with almost no waits, and batches of up to 8 actions.

**1. OpenAI's product: Skydive.** It is a voice/text desktop agent in the ChatGPT desktop app, on Mac since 14 Dec 2026 and on Windows since an update dated 18 Dec ([openai.com/index/meet-skydive](https://openai.com/index/meet-skydive/)).
- **Measured (vendor numbers):** "over 10× faster" than ChatGPT's earlier computer use. Response time (see, then click) is 17× faster on the Default tier and 26× on Fastest. OSWorld 2.1 tasks take about 2 minutes instead of 11, with "similar" accuracy. No accuracy score and no millisecond figures are published.
- **Architecture:** it sends "a live video feed of the entire desktop" instead of a screenshot loop, so the model watches the screen while actions run. Voice goes in as audio tokens, the inference stack was optimised for streaming, and the model is GPT-6.1 Terra ([MacStories](https://www.macstories.net/stories/openais-skydive-redefines-computer-use-again/)). There is no mention of an accessibility tree or batching.
- **Confidence:** high on name, date and claims; there is no independent benchmark.

**2. opensky.** Read through the web only, as untrusted data.
- **Targeting:** both methods. `app/controls/mac.js` reads the accessibility tree (AXUIElementCopyMultipleAttributeValues, ~l.64/150) and presses buttons with `AXPress` (~l.275). Each snapshot holds at most 64 controls (~l.287) and has a 160/240 ms deadline (~l.98). Vision pointing on screenshots, using a 0–1000 coordinate grid, is the fallback ([engineering post](https://saadkamal.github.io/opensky/inside-opensky/)).
- **Batching:** yes, capped at 8 actions and validated before running (same post).
- **Typing:** `CGEventKeyboardSetUnicodeString` per text chunk, one key-down/up pair each, no sleeps (`app/native.js` ~l.113-122). I could not see the chunk size.
- **Cursor:** jumps instantly with a single CGEvent mouse-move (native.js ~l.94). It borrows the real cursor and puts it back. Fixed waits are 15 ms before the click and 30 ms after (`app/pointer.js` l.29, l.37), plus 120 ms to hide its overlay before a screenshot (l.70).
- **Screenshots:** taken only when vision is needed. Local commands use none. The Gemini loop runs at 1 frame/s and skips identical frames. The accessibility snapshot is cached and reused for the same window (mac.js ~l.300).
- **Self-reported numbers:** "scroll down" by voice takes 266 ms median, of which 260 ms is the deliberate end-of-speech wait. Gemini Live takes 1.31 s from speech to first action. The local Qwen3-VL 2B model points in 1.14 s median. There is no OSWorld score.
- **Confidence:** medium-high. Line numbers are approximate because they came through a fetch summariser.

**3. Where the time goes**
- **Measured:** opensky's model and vision steps take about 1–5 s, while its local steps are in the millisecond range (sources above). Anthropic's docs call computer use the slowest option, because of a fresh screenshot after each batch. They allow several actions per response and suggest attaching the screenshot to the last result to save a round trip ([tool-combinations](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-combinations)).
- **Inference:** posting a CGEvent takes microseconds, so model round trips dominate.
- **OSWorld-Verified (aggregators only, low confidence):** Claude Opus 5 at 83.39%, human baseline about 72% ([steel.dev](https://leaderboard.steel.dev/leaderboards/osworld/)). I did not find official leaderboard rows.

**4. What claude-manager would need (inference).** We can't match Skydive, because Anthropic has no realtime video model. We can match opensky.
- Bun FFI into ApplicationServices for CGEvent and AXUIElement.
- An accessibility snapshot as text, capped at about 64 nodes and cached per window, sent instead of screenshots.
- Batched action lists ending in one screenshot or snapshot.
- Unicode typing in chunks.
- Local commands with no model call.
- Realistic per action: under 1 ms to post input plus 15–50 ms of waits; an accessibility snapshot in tens of ms; plus 1–3 s per model call, spread over each batch. Not measured.

Gaps: opensky's chunk size, screenshot API and batch code location; any independent Skydive benchmark.