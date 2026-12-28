# Fast and precise macOS control by an AI agent (T-2140)

Accessed 2026-12-28. Confidence: H = official document or paper read, M = project report read, L = anecdote or search extract.

## Summary

1. Biggest saving: several actions per model turn (Anthropic and OpenAI support it).
2. Run in order, stop at first failure, return one picture.
3. Re-check each target through Accessibility before pressing.
4. Batched AX reads are clearly faster in project measurements.
5. A running SCStream beats repeated single screenshots, on project figures.
6. Wait on AXObserver notifications with a hard cap.
7. AXPress can report success and do nothing; keep real mouse events.
8. Creative apps' drag-event limits: no reliable source.
9. Sub-point delivery to apps: no reliable source.
10. Drawing and precision need our own measurements.

## 1. Batching

- Anthropic: Claude may return several actions in one turn. Run them in order, stop at the first failure, mark the rest not executed. `zoom` returns a region at full resolution; coordinates stay in full-screenshot space. Scale coordinates back if you downscale ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool), H). For us this means one shell command taking a list.
- OpenAI: a `computer_call` holds an ordered `actions` array, run before the next screenshot ([guide](https://developers.openai.com/api/docs/guides/tools-computer-use), H).

| Data point | Value | Source | Conf. |
|---|---|---|---|
| Recommended screenshot | 1024x768 or 1280x720; web 1280x800 | [docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool) | H |
| Image limit, newer / earlier models | 2576 px and 4784 tokens / 1568 px and about 1.15 MP | same | H |
| Cost per screenshot | about 1,000 to 1,800 tokens | same | H |
| Start size, Opus 4.7 | 1080p (differs from general advice) | [blog](https://claude.com/blog/best-practices-for-computer-and-browser-use-with-claude) | H |
| Agents' steps against need, not macOS | 2.7x to 4.3x | [OSWorld-Human](https://arxiv.org/html/2506.16042v2) | H |
| Model calls' share of latency, two agents, not macOS | about 87% and 97% | same | H |
| Steps per app, single / grouped | 2.8 to 13.2 / 2.0 to 4.5 | same | H |
| UFO2 batching, Windows, OSWorld-W (10 tasks) | steps 13.30 to 7.40 (GPT-4o), 6.80 to 3.30 (o1) | [UFO2](https://arxiv.org/html/2504.14603) | M |
| UFO2 success, same set | 22.4% to 24.5%, 24.5% to 26.5% | same | M |
| UFO2 success, Windows WAA | 23.4% unchanged (GPT-4o), 25.3% to 24.7% (o1) | same | M |

OSWorld-Human's grouping is human annotation, not a measured agent. No macOS batch-against-single study found.

## 2. Checks inside a batch

- UFO2 (Windows) checks each target is enabled and visible, refreshes after each action, and stops early ([paper](https://arxiv.org/html/2504.14603), H).
- Playwright (browsers) requires an unchanged bounding box for two animation frames and that the target is what the pointer would hit ([docs](https://playwright.dev/docs/actionability), H). macOS equivalent, my inference: re-read the frame and hit-test.
- One project re-reads `AXEnabled` just before pressing, because a disabled button can report success ([PR](https://github.com/kirodotdev/KiroCrew/pull/48813), L).

| Settle timing, macOS | Value | Source | Conf. |
|---|---|---|---|
| Fixed poll in one helper | 200 ms, up to 1 s | [Orca issue](https://github.com/stablyai/orca/issues/42825) | M |
| Its cost when nothing changes, p50 | 1100 ms click, 1305 ms scroll | same | M |
| Proposed, not shipped, notification wait | read about 75 ms after a burst, at most 200 ms after the first | same | L |
| Delay in Anthropic examples, any OS | about 0.5 s | [docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool) | H |

The proposal keeps polling for apps that post no notifications. Screenshot-difference settle timings: no reliable source found.

## 3. Seeing faster

| Data point, macOS | Value | Source | Conf. |
|---|---|---|---|
| 5 AX attributes x 50 elements, M3 Max | 9.1 ms single, 3.8 ms batched | [BetterSwiftAX](https://github.com/beeper/BetterSwiftAX/pull/6) | M |
| Full child walk, about 364 elements | 55.2 to 25.4 ms | same | M |
| AXObserver register and cancel, 20 times | 0.64 to 0.83 ms | same | M |
| One-shot capture, M-series, p50 | window 89 ms, display 132 ms | [sckit-go](https://github.com/LocalKinAI/sckit-go) | M |
| Stream frame interval at 60 fps, p50 | 17.4 ms | same | M |
| Cold stream open, p50 | 81 ms | same | M |
| Another app, shot / stream | about 50 ms per shot / frames 17 to 21 ms apart | [FixDock](https://github.com/qaws81877/FixDock/pull/37) | L |
| OCR accurate / fast, M3 Max, image size not given | 207 / 131 ms | [ocrmac](https://github.com/straussmaximilian/ocrmac) | M |
| OCR accurate / fast, 1520x1440 rendered text, chip not given | 175 / 35 ms | [PR](https://github.com/marmot-protocol/whitenoise-mac/pull/1545) | L |
| OmniParser community port, M4 Max, detect + 1 / 8 icons | Core ML 172.3 / 946.4 ms; PyTorch MPS 451.8 / 1475.8 ms | [model card](https://huggingface.co/1of2/omniparser-v2-coreml-w8) | M |

- A frame interval is not end-to-end latency. A stream also needs a process that stays alive.
- ScreenCaptureKit reports `dirtyRects` per stream frame, so only changed regions can be sent ([WWDC22 10155](https://developer.apple.com/videos/play/wwdc2022/10155/), H). Gain for a model's image cost: no reliable source found.
- For canvas apps, OCR gives text positions, not controls.

## 4. Acting faster and exactly

- AXPress or AXValue speed against CGEvent: no reliable source found.
- AXPress can succeed and do nothing: [SwiftUI menu bar window, macOS 27](https://github.com/jizhi0v0/macos27-beta-issues/issues/34); [Electron renderer](https://github.com/stablyai/orca/issues/31758) (L).
- Electron may reject `AXManualAccessibility` as unsupported ([issue](https://github.com/electron/electron/issues/37465), L).
- Chrome drops plain `CGEvent.postToPid` clicks. Canvas apps and games (Blender, Unity) accept only HID-tap events preceded by a mouse move ([cua write-up](https://github.com/trycua/cua/blob/main/blog/inside-macos-window-internals.md), M). Keep HID events as default.
- `postToPid` drags do not start window-server drags. Drag events need delta X/Y, and on macOS 26+ one shared event number ([issue](https://github.com/iFurySt/open-computer-use/issues/53), M).
- Sub-point: the delta field is an integer ([old SDK header](https://github.com/phracker/MacOSX-SDKs/blob/master/MacOSX10.8.sdk/System/Library/Frameworks/CoreGraphics.framework/Versions/A/Headers/CGEventTypes.h), H). No reliable source found that fractional positions survive.
- Coalescing: AppKit exposes [`isMouseCoalescingEnabled`](https://developer.apple.com/documentation/appkit/nsevent/ismousecoalescingenabled) (H). It belongs to the receiving app (my inference), so do not count on every point arriving.
- Drag events per second in Figma, Photoshop, Preview, Freeform, Pixelmator: no reliable source found.

## 5. Drawing

- Point spacing and timing for strokes: no reliable source found.
- For drag-and-drop, not strokes, one project holds 200 ms after mouse-down and 500 ms before mouse-up, without proving the need ([PR](https://github.com/xa11y/xa11y/pull/560), L).
- Pressure: double fields `kCGMouseEventPressure` and `kCGTabletEventPointPressure`, plus a tablet-point subtype ([header](https://github.com/phracker/MacOSX-SDKs/blob/master/MacOSX10.8.sdk/System/Library/Frameworks/CoreGraphics.framework/Versions/A/Headers/CGEventTypes.h), H). [Stylus-Cast](https://github.com/juderozario08/stylus-cast) also sends proximity events (L). App support is unverified.
- SVG: browsers give points along a path with [`getPointAtLength`](https://developer.mozilla.org/en-US/docs/Web/API/SVGGeometryElement/getPointAtLength). macOS stroke pipeline: no reliable source found. My suggestion: flatten curves in the helper and sample by distance.
- Snapping: Preview's Sketch tool replaces a recognised drawing with a standard shape; the original can be picked from a palette ([Apple](https://support.apple.com/guide/preview/annotate-an-image-prvw1501/mac), H).

## 6. No reliable source found

AXPress against CGEvent speed; app drag-event rates; stroke spacing and timing; sub-point delivery; screenshot-difference settling; macOS batch-against-single success.

## What I would test myself

1. Task time and success: single commands against batches.
2. Capture latency: single shot against a warm SCStream on our Macs.
3. AX tree read, single against batched, on Chrome, Electron and SwiftUI apps.
4. Time from press to last AXObserver notification, and which apps send none.
5. AXPress against HID click: success and time per app, checked by picture.
6. Fractional positions: what a test window receives.
7. Drag point interval against points received and line shape in Preview, Freeform, Figma, Pixelmator.
8. OCR time and position accuracy on our window pictures.
