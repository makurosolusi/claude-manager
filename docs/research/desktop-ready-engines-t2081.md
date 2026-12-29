# Ready-made macOS desktop engines vs our own (T-2204, task #373)

Read on 29 Dec 2026, web only; nothing was downloaded or run. Marks: [source read] = code file fetched (through a fetch tool that summarises and quotes, so re-check a line before relying on it); [docs] = README or vendor page; [claim] = issue report, blog or search summary. Dates are release or last-commit dates; "acc." = only the access date is known. Single issue links are built from the numbers in the search results; the issue pages were not opened.

## Short answer

- Replace as a whole: **No.** No engine read here is proven to meet all of (a)–(g).
- Common gap is (d): stop in the middle of a step, and approval the agent cannot give itself, per risky step.
- Closest to try: **munim-computer-use** (Apache-2.0, v0.20.3, 24 Dec) or **OpenSkydive** (Mars-CRM-Agent, MIT, v0.1.67, 28 Dec). Both ask per app, not per risky step; (c) and mid-step stop are unproven.
- Part to replace: Accessibility reading/observing with **AXorcist** (MIT, v0.2.7, 23 Dec); key-code/layout mapping with **Sauce** (MIT, commit 23 Dec).
- No maintained stand-alone library for background (pointer-free) input was found.
- The owner's suspicion is partly right: several young projects now build the same thing; none is proven to cover our stop and approval rules.
- Watch: macOS 27.3 moves app-controlling tools to a new permission (affects us on upgrade, not on 15.6).

## Engines against (a)–(g)

(a) macOS 15.6, (b) licence, (c) behind windows, pointer and front untouched, (d) stop within ~1 s and approval before a risky step, (e) no cloud/forced telemetry, (f) only Accessibility + Screen Recording, (g) CLI/library. "docs" = promised, not proven.

| Engine (date) | a | b | c | d | e | f | g |
|---|---|---|---|---|---|---|---|
| [munim](https://github.com/munimtechnologies/munim-computer-use) (24 Dec) | 14+ docs | Apache-2.0 | docs | **part**: Esc twice; per-app alert | not mentioned | code comment: no Input Monitoring | CLI/MCP |
| [OpenSkydive](https://github.com/Mars-CRM-Agent/OpenSkydive) (28 Dec) | 14+ docs | MIT | docs, with exceptions | **part**: hotkey; per-app | **part**: optional sign-in, log upload | not checked | CLI docs |
| [blood-computer-use](https://github.com/robzilla1738/blood-computer-use) (23 Dec) | 15+ docs | MIT | docs; private SkyLight calls | **part**: see below | not mentioned | docs | CLI + C library |
| [apohl79/computer-use-mcp](https://github.com/apohl79/computer-use-mcp) (22 Nov) | 14+ docs | MIT | docs | **part**: agent approves itself | local metrics, can be off | docs | CLI/MCP |
| [hush](https://github.com/OgnjenAdzic28/hush) (v0.10.0, 27 Dec) | 15+ docs | MIT | docs; may move windows | **no** | not mentioned | docs | CLI/MCP |
| [UCU](https://github.com/aha-duoduoduo/UCU) (v0.5.1, 28 Dec) | 14+, arm64 docs | MIT | **part**: may borrow pointer | **part**: Esc x3; per-app | docs: none | not checked | MCP docs |
| [iFurySt/open-computer-use](https://github.com/iFurySt/open-computer-use) (v1.1.7, 10 Dec) | 14+ docs | MIT | not stated | not mentioned | not mentioned | docs | CLI/MCP |
| cua-driver / Peekaboo / agent-desktop | known | known | tried or reviewed 27–28 Dec | cua: cancel did not stop the step (our trial) | — | — | — |

### All but one (case 2), with proof. (c) is unproven for every one of these.

- **blood** misses (d) mid-step. A thread-safe stop exists (`computer_use_stop`, [library.blood](https://github.com/robzilla1738/blood-computer-use/blob/main/cabi/library.blood), 23 Dec) [source read], but typing, drag and scroll loops in [input.m](https://github.com/robzilla1738/blood-computer-use/blob/main/mac/input.m) check no flag, and `wait` in [steps.blood](https://github.com/robzilla1738/blood-computer-use/blob/main/src/steps.blood) polls without one (23 Dec) [source read]. Stop is checked between steps. Approval is a real native alert with a 120 s limit ([stage.m](https://github.com/robzilla1738/blood-computer-use/blob/main/mac/stage.m), 23 Dec) [source read]; the person is asked, not our caller. Risk: all 8 commits are from one day, 23 Dec ([commits](https://api.github.com/repos/robzilla1738/blood-computer-use/commits?per_page=8)); core is in the "Blood" language.
- **munim** misses per-step approval: [Policy.swift](https://github.com/munimtechnologies/munim-computer-use/blob/main/macos/Sources/Policy.swift) (24 Dec) asks once per app per session; the agent cannot approve itself [source read]. [UserStop.swift](https://github.com/munimtechnologies/munim-computer-use/blob/main/macos/Sources/UserStop.swift): two Esc presses or voice "stop"; checked at call start, between `run_steps` steps and in waits; a stop during one typing or drag call is not shown; no stop command for a calling program was seen [source read].

### Where README and code differ (the code is what counts)

- apohl79 says risky actions need confirmation. [SafetyPolicy.swift](https://github.com/apohl79/computer-use-mcp/blob/main/Sources/computer-use-mcp/Core/SafetyPolicy.swift): the agent just resends with `confirm: true` (22 Nov) [source read]. Cancel exists (`cancel` request, client disconnect: [DaemonServer.swift](https://github.com/apohl79/computer-use-mcp/blob/main/Sources/computer-use-mcp/Daemon/DaemonServer.swift)); drag checks it mid-way, typing and scroll loops do not ([Input.swift](https://github.com/apohl79/computer-use-mcp/blob/main/Sources/computer-use-mcp/Core/Input.swift), 22 Nov) [source read].
- hush `confirm` limits: the agent adds the word `confirm` itself ([confirm.rs](https://github.com/OgnjenAdzic28/hush/blob/main/crates/hush-engine/src/confirm.rs), 27 Dec). MCP calls run one at a time and `notifications/cancelled` is dropped ([lib.rs](https://github.com/OgnjenAdzic28/hush/blob/main/crates/hush-mcp/src/lib.rs), 27 Dec) [source read]. A signal ends the whole process ([signals.rs](https://github.com/OgnjenAdzic28/hush/blob/main/crates/hush/src/signals.rs), 27 Dec).
- UCU says it leaves mouse and focus alone "whenever possible" and borrows them for hover menus [docs, 28 Dec]; [input.go](https://github.com/aha-duoduoduo/UCU/blob/main/internal/engine/input.go) has a front-window path that checks the real pointer and focus, and no context cancellation [source read].
- OpenSkydive crash upload, tied to "Share usage log" and sign-in, is a draft, not merged ([PR 260](https://github.com/Mars-CRM-Agent/OpenSkydive/pull/260), 25 Dec) [claim]. The log setting's default was not checked.

### How to try the closest one safely (not done; needs the owner's yes to install)

A separate macOS user, scratch windows only, `ask` policy. Check: stop during a 2,000-character type and a long drag; pointer position and front app before and after each step; outgoing network connections; whether a program (not a key press) can stop it.

## New since 27 December

- cua-driver: no release newer than [0.87.0](https://github.com/trycua/cua/releases?q=cua-driver&expanded=true) (27 Dec) seen on the filtered release page [docs]. New issues 28 Dec: [#10861](https://github.com/trycua/cua/issues/10861), [#10921](https://github.com/trycua/cua/issues/10921), [#11015](https://github.com/trycua/cua/issues/11015) [claim].
- Peekaboo: latest release still [4.11.1](https://github.com/openclaw/Peekaboo/releases) (23 Dec) [docs]. New issues 28 Dec: [#1336](https://github.com/openclaw/Peekaboo/issues/1336), [#1338](https://github.com/openclaw/Peekaboo/issues/1338) [claim].
- agent-desktop (now under `vercel-labs`): latest seen still [1.4.1](https://github.com/lahfir/agent-desktop/releases) (9 Dec) [docs]. The 28–29 Dec issues seen are Windows/Linux.
- Releases dated 28 Dec among candidates: [UCU v0.5.1](https://api.github.com/repos/aha-duoduoduo/UCU/releases?per_page=2), [OpenSkydive v0.1.67](https://api.github.com/repos/Mars-CRM-Agent/OpenSkydive/releases?per_page=2) [docs].

## Open bugs of the three main candidates that match our problems

Counts are GitHub search totals on 29 Dec, not hand-sorted; only titles and dates were read [claim].

- cua: 247 open for [cua-driver macos](https://api.github.com/search/issues?q=repo:trycua/cua+is:issue+is:open+cua-driver+macos&per_page=60&sort=created); 9 for [safari](https://api.github.com/search/issues?q=repo:trycua/cua+is:issue+is:open+safari&per_page=15), 35 for [chrome background](https://api.github.com/search/issues?q=repo:trycua/cua+is:issue+is:open+chrome+macOS+background+cua-driver&per_page=8), 21 for [cancel](https://api.github.com/search/issues?q=repo:trycua/cua+is:issue+is:open+cancel+cua-driver&per_page=15).
- agent-desktop: [34 open in total](https://api.github.com/search/issues?q=repo:vercel-labs/agent-desktop+is:issue+is:open&per_page=60&sort=created), [15 match "macOS"](https://api.github.com/search/issues?q=repo:vercel-labs/agent-desktop+is:issue+is:open+macOS&per_page=30&sort=created&order=asc).
- Peekaboo: [6 open in total](https://api.github.com/search/issues?q=repo:openclaw/Peekaboo+is:issue+is:open&per_page=60&sort=created); only three touch our problems.

| Project | Issue (opened) | Problem |
|---|---|---|
| cua | [#10861](https://github.com/trycua/cua/issues/10861) (28 Dec) | background click that opens a menu leaves the window above others |
| cua | [#9192](https://github.com/trycua/cua/issues/9192) (4 Dec) | background actions undo the user's own app switches |
| cua | [#5182](https://github.com/trycua/cua/issues/5182) (14 Oct) | Safari: text goes into the previously focused field |
| cua | [#10308](https://github.com/trycua/cua/issues/10308) (24 Dec) | Chrome: set_value drops the last character |
| cua | [#3796](https://github.com/trycua/cua/issues/3796) (13 Sep) | RFC: cancel one in-flight call (still open) |
| agent-desktop | [#953](https://github.com/vercel-labs/agent-desktop/issues/953) (11 Dec) | headless type inserts nothing in browser fields; success for password fields |
| agent-desktop | [#954](https://github.com/vercel-labs/agent-desktop/issues/954) (11 Dec) | Safari: set-value fires no `input` event |
| agent-desktop | [#1035](https://github.com/vercel-labs/agent-desktop/issues/1035) (22 Dec) | focus without moving the pointer not exposed in CLI |
| agent-desktop | [#998](https://github.com/vercel-labs/agent-desktop/issues/998) (16 Dec) | click refused under click-through overlays |
| agent-desktop | [#1012](https://github.com/vercel-labs/agent-desktop/issues/1012) (21 Dec) | Chrome helper makes focus-window ambiguous |
| Peekaboo | [#922](https://github.com/openclaw/Peekaboo/issues/922) (4 Oct) | cold background click does not reach a passive AppKit receiver |
| Peekaboo | [#1338](https://github.com/openclaw/Peekaboo/issues/1338) (28 Dec) | agent cannot tell the frontmost window over MCP |
| Peekaboo | [#1336](https://github.com/openclaw/Peekaboo/issues/1336) (28 Dec) | agent cannot see the mouse cursor |

## Official options

- **Claude Code CLI computer use** ([docs](https://code.claude.com/docs/en/computer-use), acc. 29 Dec) [docs]: macOS 14+; background work on macOS 15+ with v2.1.340+; needs an interactive session, **not available with `-p`**; paid claude.ai plans; one session at a time; Esc stops; approval per app. The page says nothing about the Agent SDK.
- [Changelog](https://code.claude.com/docs/en/changelog): the 14–21 Dec entries read show no computer-use change [docs]. 1–13 Dec was not read (page too long).
- **OpenAI Codex computer use:** no official stand-alone component found. A community bridge calls it "an internal desktop integration rather than a stable third-party SDK" ([repo](https://github.com/songkeys/claude-codex-computer-use), acc. 29 Dec) [claim]. [lcu](https://github.com/amontlabs/lcu) (commit 23 Dec) is MIT but needs the installed ChatGPT app for the engine [docs].
- **XCUIAutomation:** Apple presents it for UI testing with Xcode ([page data](https://developer.apple.com/tutorials/data/documentation/xcuiautomation.json), acc. 29 Dec) [docs]; no supported use outside tests was found.
- **App Intents / Foundation Models:** an app must adopt App Intents to be callable; Foundation Models calls the developer's own tools ([guide](https://yage.ai/share/ios27-siri-app-intents-foundation-models-en-20260919.html), 19 Sep) [claim, search summary]. Neither is a way to click in arbitrary apps.
- **macOS 27.3:** controlling apps now needs "System & App Protection Override", grantable per target app; old grants remain ([TidBITS](https://tidbits.com/2026/12/08/macos-27-3-makes-powerful-app-permissions-scarier-and-more-confusing/), 8 Dec) [claim]; Claude's docs name the same setting [docs]. This changes (f) on 27.3+.

## Libraries for a part

| Library (date) | Licence | Could take over | Note |
|---|---|---|---|
| [AXorcist](https://github.com/openclaw/AXorcist) (v0.2.7, 23 Dec) | MIT | element queries, observers, typing/scroll events | macOS 14+; bounds Accessibility message time, returns partial trees, retries observer registration [docs]. Background delivery not addressed |
| [Sauce](https://github.com/Clipy/Sauce) (commit 23 Dec) | MIT | key codes across keyboard layouts (QWERTY, Dvorak) | [docs] |
| [enigo](https://github.com/enigo-rs/enigo) (commit 7 Dec) | MIT | cross-platform input from Rust | maintained; its handling of background windows not checked |
| [blood C library](https://github.com/robzilla1738/blood-computer-use) (23 Dec) | MIT | reference for background input, or whole engine via C | one day of history |

Not maintained (no commit since Oct 2026): [AXSwift](https://github.com/tmandry/AXSwift) (MIT, 25 Jul 2023); [Swindler](https://github.com/tmandry/Swindler) (MIT, 31 Dec 2023); [nut.js](https://github.com/nut-tree/nut.js) (no SPDX licence reported, 1 May 2024); Hammerspoon [axuielement folder](https://api.github.com/repos/Hammerspoon/hammerspoon/commits?path=extensions/axuielement&per_page=2) (18 Nov 2025; the rest of Hammerspoon not checked).

## Not usable

- [Skyfall](https://github.com/PycKamil/skyfall) (commit 28 Dec): needs macOS 27 [docs].
- [lcu](https://github.com/amontlabs/lcu) (23 Dec): depends on the closed ChatGPT runtime [docs].
- [faster-mac-use](https://github.com/lifan-builds/faster-mac-use) (29 Dec): AGPL-3.0, fails (b).
- [nanoMuse](https://github.com/nano-muse/nanoMuse) (28 Dec), [Open-Interface](https://github.com/AmberSahdev/Open-Interface) (18 Nov): GPL-3.0, fail (b).
- Claude Code computer use: interactive sessions only; Codex computer use: closed, not a component (both above).

## Not found / not checked

- Not found: an engine proven on all of (a)–(g); a stand-alone maintained library for pointer-free background input; an official Codex component; new macOS 26/27 Accessibility interfaces in Apple's own documents; ScreenCaptureKit helper libraries (not searched by name).
- Meet (a)/(b) by their listing but (c)/(d) code not read: iFurySt; [pi-computer-use](https://github.com/injaneity/pi-computer-use) (MIT, 14+, commit 27 Dec); [QwenLM/open-computer-use](https://github.com/QwenLM/open-computer-use) (Apache-2.0, 27 Dec, names `cua-driver` as its runtime; macOS version not stated).
- Seen in search lists only, not opened (macOS version unknown): [clawdcursor](https://github.com/AmrDab/clawdcursor), [pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use), [vision-cua](https://github.com/jugchxxx/vision-cua), [hands](https://github.com/danhdox/hands), [Waisland](https://github.com/DefensiveSniper/Waisland) (all MIT or Apache-2.0, commits 25–28 Dec).
- The search was not exhaustive: only first result pages were read (long pages were cut).
- Not checked: Anthropic issue #106877 again; OpenSkydive native engine code; issue bodies.
