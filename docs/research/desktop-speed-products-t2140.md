# Fast computer-use products: the mechanisms (T-2140)

All pages accessed 2026-12-28. "claim" = a number only its author reports.

## Summary

1. Skydive is OpenAI's closed product: one model gets live video and audio ([launch](https://openai.com/index/meet-skydive/)).
2. "OpenSkydive" is several unrelated projects; [ThinkFlowLab](https://github.com/ThinkFlowLab/openSkydive) matches the spelling, [Anil-matcha](https://github.com/Anil-matcha/open-skydive) has more stars.
3. Freefall is [walidboulanouar/freefall](https://github.com/walidboulanouar/freefall), open source.
4. claude-dive wraps [DeskDive](https://github.com/lymvista/deskdive), not any of those three.
5. Speed trick one: several steps per model reply.
6. Speed trick two: the action's result already carries the new screen.
7. Accuracy: name or number targets from the accessibility tree, then a check.
8. All speed numbers found are the makers' own.
9. Precise drawing is shown in single social posts; the stroke method is not published.
10. For us the model turn is the cost, so fewer turns beats a faster helper.

## Products

| Product | Sees | Acts | Actions per turn | Model | Speed claim | Source, confidence |
|---|---|---|---|---|---|---|
| Skydive | live desktop video, audio | mouse, keyboard; method unpublished | unpublished | GPT-6.1 Terra | 17x/26x faster response; OSWorld 2.1 task 11→2 min (OpenAI, claim) | [launch](https://openai.com/index/meet-skydive/), [press](https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime); high |
| Freefall | changed frames; numbered AX elements in app-limited modes | Accessibility, input to one app, or real mouse | one command per line, run as it streams | any; small "decision model" for done/risky | "scroll down" 23 ms, no model; click 1.7 s with model (own benchmark, simulated app, claim) | [repo](https://github.com/walidboulanouar/freefall); medium |
| openSkydive (ThinkFlowLab) | AX tree, screenshots | native drivers | several steps per call | any vision + tools model | 218 vs 10 clicks/min, Linux; 57 s vs 98 s once (claim) | [repo](https://github.com/ThinkFlowLab/openSkydive); medium |
| open-skydive (Anil-matcha) | changed, downscaled screenshots | real mouse, or inside a background app | line by line as it streams | cloud, plan CLIs, local | none | [repo](https://github.com/Anil-matcha/open-skydive); medium |
| open-skydive (Rikinshah787) | 10 fps frames, AX names | mouse, keyboard | tools run when arguments finish streaming | any; live voice models | 42 ms reflex without a model (claim) | [repo](https://github.com/Rikinshah787/open-skydive); medium |
| Codex computer use | AX tree, window screenshot | element number; own cursor, background | wrappers can batch | OpenAI | none | [MacStories](https://www.macstories.net/notes/openais-new-codex-app-has-the-best-computer-use-feature-ive-ever-tested/), [third-party CLI](https://github.com/sontallive/codex-computer-use); low on internals |
| Claude computer use | screenshot, zoom | mouse, keyboard; background on macOS 15+ | a batch, stop at first failure | Claude | none | [API](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool), [CLI](https://code.claude.com/docs/en/computer-use); high |
| cua-driver | window tree plus screenshot | private `SLEventPostToPid`, background | caller decides | any | none | [repo](https://github.com/trycua/cua), [blog](https://cua.ai/blog/inside-macos-window-internals); medium |
| Peekaboo | numbered elements, annotated screenshot | click by ID, background when possible | unpublished | hosted or local | none | [repo](https://github.com/openclaw/Peekaboo); medium |
| Agent S3 | screen (not examined) | GUI agent | not examined | configurable | OSWorld 66%, 72.6% with best-of-N (own, claim) | [repo](https://github.com/simular-ai/Agent-S); low |
| UI-TARS desktop | screenshot | mouse, keyboard | unpublished | UI-TARS, Seed-VL | none | [repo](https://github.com/bytedance/UI-TARS-desktop); medium |

Facts (who, licence, price, release, size):

- Skydive: OpenAI, closed; no separate price, uses ChatGPT plan limits; released 14 Dec 2026 ([launch](https://openai.com/index/meet-skydive/)). User count not found.
- Freefall: MIT, free with your own model; 45.6k stars as shown; v0.3.1 on 23 Dec; first release date not found ([repo](https://github.com/walidboulanouar/freefall)).
- openSkydive: Apache-2.0, 450 stars ([repo](https://github.com/ThinkFlowLab/openSkydive)). Anil-matcha: MIT, 5.0k ([repo](https://github.com/Anil-matcha/open-skydive)). Rikinshah787: MIT/Apache-2.0, 50 ([repo](https://github.com/Rikinshah787/open-skydive)). First release dates not found.
- Codex computer use: closed, launched April 2026 ([release note](https://ai-tldr.dev/releases/openai-codex-app-26415/)). Claude: closed, in paid plans ([CLI](https://code.claude.com/docs/en/computer-use)), launched March 2026 ([MacRumors](https://www.macrumors.com/2026/03/24/claude-use-mac-remotely-iphone/)).
- cua MIT, 37.3k stars; Peekaboo MIT, 5.7k; UI-TARS Apache-2.0, 39.6k, archived (repos above). Price, first release for these and Agent S not checked.

## claude-dive

**What it is.** A Mac voice app that drives your own Claude Code; unofficial, built on DeskDive ([README](https://github.com/charlesdove977/claude-dive)). Apache-2.0 or MIT; 6 stars; created 17 Dec, last push 18 Dec 2026 ([API](https://api.github.com/repos/charlesdove977/claude-dive)). It builds DeskDive commit `bea062d` plus its own patch ([install.sh](https://github.com/charlesdove977/claude-dive/blob/main/install.sh)). DeskDive (MIT/Apache, 6.7k stars) calls itself a Skydive alternative and credits open-skydive and Freefall for ideas, not code ([NOTICE](https://github.com/charlesdove977/claude-dive/blob/main/THIRD_PARTY_LICENSES/deskdive/NOTICE)).

**One task through the code.**

- Speech becomes text locally with Whisper ([speech.py](https://github.com/charlesdove977/claude-dive/blob/main/src/speech.py)).
- `send()` attaches a screenshot and control list to the words, so the model need not look first ([listen.mjs](https://github.com/charlesdove977/claude-dive/blob/main/src/listen.mjs)).
- Seeing: picture up to 1440×900. [names.swift](https://github.com/charlesdove977/claude-dive/blob/main/src/names.swift) reads at most 160 controls in 0.7 s, visible rows only, and switches on Electron trees with `AXManualAccessibility`.
- Target: a 0-1 position, or `click_name`: exact then prefix match, scroll into view, retry up to 2.5 s (same files).
- Press: no AXPress. DeskDive posts CGEvents to the system-wide HID tap, so the real pointer moves ([macos.rs](https://github.com/lymvista/DeskDive/blob/bea062db9e93bc136875e3a00cb411fd57bcabb8/src/desktop/macos.rs)).
- Type: Unicode CGEvent; into Claude Code terminals, clipboard and Cmd+V ([listen.mjs](https://github.com/charlesdove977/claude-dive/blob/main/src/listen.mjs)).
- Drag: two points. The non-continuous path passes one from/to primitive, and the Mac code posts no in-between points ([motion.rs](https://github.com/lymvista/DeskDive/blob/bea062db9e93bc136875e3a00cb411fd57bcabb8/src/control/motion.rs)).
- Drawing: none in apps; DeskDive's shapes are overlay marks ([canvas.rs](https://github.com/lymvista/DeskDive/blob/bea062db9e93bc136875e3a00cb411fd57bcabb8/src/control/canvas.rs)).

**Model and turns.** `claude-opus-5-5` at low effort. One tool, `do`, up to 12 steps, stopping at the first failure. Between steps: 150 ms after clicks and keys, up to 4 s for an opened app. Then the screen is polled every 80 ms until unchanged (800 ms cap) and returned with the names. The check is the model reading that picture ([listen.mjs](https://github.com/charlesdove977/claude-dive/blob/main/src/listen.mjs)).

**Safety.**

- Risky steps ask "Confirm action?" for about 10 s; Claude cannot approve itself ([README](https://github.com/charlesdove977/claude-dive)).
- Risk is a list: delete keys, shell-like text, labels such as delete, send, purchase ([gate.rs](https://github.com/lymvista/DeskDive/blob/bea062db9e93bc136875e3a00cb411fd57bcabb8/src/control/gate.rs)). My inference, untested: `click_name` reaches DeskDive as a bare point, so a "Send" button may not match.
- Stop: Escape twice, Stop button, or voice; touching mouse or keyboard pauses ([README](https://github.com/charlesdove977/claude-dive)).
- Passwords: only a prompt instruction not to type them; secure field values are not read ([listen.mjs](https://github.com/charlesdove977/claude-dive/blob/main/src/listen.mjs), [names.swift](https://github.com/charlesdove977/claude-dive/blob/main/src/names.swift)).
- Permissions: Microphone, Accessibility, Screen Recording for the terminal app ([README](https://github.com/charlesdove977/claude-dive)).

**Take over:** the batch tool; screen sent with the request and each result; wait-until-still; click by name with scrolling.
**Do not take over:** taking the real pointer, two-point drags, the word-list risk gate, patching a third-party binary.

## What makes them fast

1. **Several steps per turn:** claude-dive, [Claude](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool), openSkydive, DeskDive (12-step [workflow](https://github.com/lymvista/deskdive)), a [Codex wrapper](https://github.com/sontallive/codex-computer-use).
2. **Run while the model still writes:** Freefall, both open-skydive repos in the table.
3. **No model for trivial commands:** Freefall, Anil-matcha.
4. **Continuous video instead of screenshot turns:** Skydive; Freefall and open-skydive stream frames too.
5. **Send only changes:** changed frames (Freefall, Anil-matcha), tree diffs (Codex wrapper).
6. **Wait until the screen is still, not a fixed time:** claude-dive, Rikinshah787.

## What makes them accurate

- Targets by element number or name, not pixels: Codex, cua, Peekaboo, Freefall, claude-dive (links above).
- Zoom: a region at full resolution ([Claude](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)).
- Check before the click: match against accessibility names (Rikinshah787). After typing: read the field back (same [repo](https://github.com/Rikinshah787/open-skydive)).
- A second small check before "done" (Rikinshah787, Freefall).
- Instruction text before the screenshot improves clicks ([Claude docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool), vendor advice).

## How they draw

- Claude's API: two-point drag, or mouse down, several moves, mouse up, for in-between points ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)).
- DeskDive has a second mode that replays a timed pointer path from a motor model ([motion.rs](https://github.com/lymvista/DeskDive/blob/bea062db9e93bc136875e3a00cb411fd57bcabb8/src/control/motion.rs)).
- Demo, claim: GPT-6.3 painted the Mona Lisa with 55,759 strokes; method not shown ([AGI Hunt](https://agihunt.info/en/story/1a287af42b9eafe02c42455aeec)). My inference: that many strokes came from generated code, not one model turn each.
- Demo, claim: Opus 5.5 did it in JS Paint in about 20 minutes ([copy of post](https://promptmotion.org/prompts/p-8cc86c8f)).
- Skydive's own "drawing" is mainly overlay annotation ([launch](https://openai.com/index/meet-skydive/)). One user reports a good diagram in TLDraw ([HN](https://news.ycombinator.com/item?id=50895017)).

## Not found or unsure

- All three names were found.
- "Freefall" also matches [Manikanth1801/freefall](https://github.com/Manikanth1801/freefall) (0 stars).
- No independent speed or accuracy measurement found. One user says Skydive was sometimes slower than by hand ([quoted](https://mjtsai.com/blog/2026/12/18/skydive/)).
- Skydive's input method, batching and frame rate are unpublished.
- cua's mechanism comes from its blog; source not read. It says canvas apps still need brief activation.
- Only the first part of the HN thread was read.
