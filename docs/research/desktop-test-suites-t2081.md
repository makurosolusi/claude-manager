# Test suites for the desktop mouse-and-keyboard engine (T-2205)

All links accessed 2026-12-29. Nothing was downloaded, installed or run. Pages were read through a fetch tool that summarises them.
Marks (confidence): [source read] = repo file or listing opened (high); [docs] = README, docs or paper opened (medium); [claim] = search summary or third party, page not opened (low).

## Short answer

1. No single suite found covers everything or runs our engine as it is (see [Table](#table)); we write a fixed script and borrow apps and pages.
2. Take the [cua-driver fixture apps][cua-fx] first: AppKit, SwiftUI, web ([scenarios][cua-sc]); MIT [source read][cua-lic], no model [docs][cua-mx]; apps build locally [docs][cua-fxr], but their own runner needs a VM [docs][cua-run].
3. They should find faults in clicks, text, menus, popups, sheets, scroll, disabled controls, and "acted but returned an error" (our close-tab kind) [source read][cua-sc].
4. Take [UI Testing Playground][uitap] second, served locally, no VM or model, Apache-2.0 [docs][uitap]: covered, moving, delayed, renamed, hidden controls [source read][uitap-views].
5. Not met by any ready case found: Safari's tab bar, a ticking clock, a wait for cut-short text ([Gaps](#gaps)).
6. Skip the AI benchmarks: they score models and the macOS ones run in a VM or cloud [docs][mw], [docs][ma], [docs][mab].

## Table

### Engine-level suites and fixtures
| Suite | Covers and size | Start | Checks end state? | VM? | Model? | Licence | Task list |
|---|---|---|---|---|---|---|---|
| cua-driver harness | AppKit 14, SwiftUI 12 scenarios, shared web page [source read][cua-sc]; 40 cells per web harness, AX and pixel, background and foreground [docs][cua-mx] | Apps: `tests/fixtures/build/macos.sh`, needs Xcode tools (Node for Electron, Rust for Tauri) [docs][cua-fxr] | Yes: state labels, fixture journal, focus sentinel [docs][cua-mx] | Own GUI runner: yes, Lume VM [docs][cua-run]. Building the apps: no VM named [docs][cua-fxr] | No [docs][cua-mx] | MIT [source read][cua-lic] | [scenarios.json][cua-sc] |
| agent-desktop e2e | 12 scenario files [source read][ad-sc]; SwiftUI fixture app [source read][ad-app] | `AGENT_DESKTOP_E2E_EXCLUSIVE=1 bash tests/e2e/run.sh` [docs][ad-e2e] | Yes: separate accessibility observation [docs][ad-e2e] | No: plain macOS with Accessibility permission; some cases move the real cursor [docs][ad-e2e] | No [docs][ad-e2e] | Apache-2.0 [source read][ad] | [scenarios][ad-sc] |
| Peekaboo Playground | SwiftUI app: click, text, controls, pickers, scroll, gestures, windows, drag, keys [docs][pb-readme] | `xcodebuild` the project [docs][pb-dir]; fixtures on Cmd+Ctrl+1..8 [docs][pb-plan] | Yes, by hand: OSLog subsystem `boo.peekaboo.playground` and UI state [docs][pb-readme], [docs][pb-plan] | No VM named; plan keeps the app in front on Space 1 [docs][pb-plan] | No [docs][pb-plan] | MIT [source read][pb-lic] | [tool test plan][pb-plan] |
| Appium mac2 functional tests | 9 e2e files [source read][ap-dir]; one drives TextEdit (type, bold, clear, shift keys, context menu) [source read][ap-int] | Needs Appium (XCTest based) [claim][ap]; current command not verified | Yes, mostly exact values [source read][ap-int] | No VM in the file read [source read][ap-int] | No [source read][ap-int] | Apache-2.0 [claim][ap] | [test/functional][ap-dir] |

To use any of these with our engine, keep the app and expected state and replace the driver with our script (proposal). agent-desktop state is exposed only as accessibility values, with no log or file [source read][ad-app].

### Benchmarks for AI models (they do not test an engine; only task ideas are reusable)
| Benchmark | Size | VM or cloud? | Model, or fixed script possible? | End state check | Licence | Reuse by hand |
|---|---|---|---|---|---|---|
| macOSWorld | 202 tasks [docs][mw-paper] | AWS Mac instance; community VMware variant [docs][mw] | Model in its runner [docs][mw]; graders are separate scripts, so a fixed script could drive (inference) | AppleScript, JavaScript, zsh graders [docs][mw-paper] | Tasks CC BY-NC 4.0, non-commercial [docs][ma] | [tasks/][mw-tasks]: sys_and_interface, file_management [source read][mw-tasks] |
| MacArena | 49 own tasks plus ported ones [docs][ma-paper] | UTM VM [docs][ma] | Model in its runner [docs][ma]; script possible (inference) | Scripts inspect final VM state [docs][ma-paper] | Code licence not found [docs][ma] | [macarena tasks][ma-tasks] [source read][ma-tasks] |
| MacAgentBench | 676 tasks, 25 apps [docs][mab] | 50 GB macOS VM image run via Docker [docs][mab] | Model in its runner; rule-based graders [docs][mab] | Yes [docs][mab] | MIT [docs][mab] | [tasks/][mab-tasks]: safari, finder, mac_system_settings [source read][mab-tasks] |
| cua-driver-bench | 10 tasks [docs][cdb] | Recommends a spare Mac or VM; assumes macOS 26 [docs][cdb] | Model for runs; oracle scripts solve tasks without one [docs][cdb-t] | Checkers read app state and event log [docs][cdb] | FSL-1.1-MIT, "Competing Use" excluded [docs][cdb-r] | [TASKS.md][cdb-t]; our engine may count as competing, so copy ideas, not code |
| OSWorld 2.0 | 108 tasks [claim][osw-site] | Real OS environments [claim][osw-site] | Model benchmark [claim][osw-site] | Checkpoints [claim][osw-site] | Apache-2.0 [claim][osw] | Task code is gated on Hugging Face [claim][osw] |
| ScreenSuite | Model benchmarks, none for macOS [docs][ss] | Docker; multi-step needs KVM [docs][ss] | Tests models only [docs][ss] | Per benchmark [docs][ss] | Apache-2.0 [docs][ss] | None for us |
| OSUniverse | Desktop tasks [docs][osu] | Docker unless own runner [docs][osu] | Model; validator uses Gemini [docs][osu] | Model-judged [docs][osu] | MIT [docs][osu] | `testcases/` [docs][osu] |
| AgentStudio | 205 tasks [docs][as] | Not stated; Ubuntu install step [docs][as] | Agent benchmark [docs][as] | Auto-evaluation [docs][as] | AGPL-3.0 [docs][as] | Little: no macOS stated [docs][as] |

cua-bench, the separate Cua benchmark package, runs macOS only in a local VM [claim][cuab].

### Raw material: pages and apps without checks for us (local, no model; VM not needed, by inference)
| Source | Content | How to read the end state | Licence |
|---|---|---|---|
| [UI Testing Playground][uitap] | 29 scenario views [source read][uitap-views]; `npm install`, `node app.js`, localhost:3000 [docs][uitap] | Page state; add a script that posts it to our local server (proposal) | Apache-2.0 [docs][uitap] |
| [the-internet][ti] | 76 examples [source read][ti-list]; `bundle install`, `rackup` [docs][ti] | Page state, same way | Apache-2.0 and MIT [docs][ti] |
| [WAI-ARIA APG examples][apg] | 69 pages of web widgets [docs][apg]; about 60 regression tests state expected behaviour [source read][apg-t] | DOM attributes such as `aria-pressed` [source read][apg-b]; its tests use Selenium [source read][apg-b] | W3C Software and Document [docs][apg-lic] |
| [guinea-pig][gp] (WebdriverIO) | iframes, shadow DOM, stale, pointer, table pages [source read][gp] | Page state | MIT [source read][gp] |
| [Playwright input assets][pw] | 16 HTML files, among them an animating button [source read][pw] | `window.clicked` [source read][pw-anim] | Apache-2.0 [docs][pw-repo] |
| [Apple TableViewPlayground][apple] | View-based NSTableView and NSOutlineView, from 2017 [claim][apple] | Add our own log | Not checked |
| [CatalystControlsGallery][cat], [Qt Widgets Gallery][qt], [SwingSet3][sw] | Catalyst [docs][cat], Qt [docs][qt], Java Swing [claim][sw] control galleries | Add our own log | Catalyst: none stated [docs][cat]; others not checked |

## A sweep we can run on our Mac

This is a proposal. Per cell: reset the app, run a fixed script through the engine (no model), read the end state from a channel the engine does not report (event log, journal POST, saved file, or a separate reader), and check that front app, focus, pointer and the owner's window did not change. Repeat 20 times. Count four outcomes: true success, true failure, false failure (the Safari "close tab" kind), false success.

Keys: CA, CS, CW = cua AppKit, SwiftUI, web page [source read][cua-sc], [source read][cua-web]; BL = BenchLab AppKit app, FSL, ideas only [docs][cdb-t]; PB = Peekaboo [docs][pb-readme]; AD = agent-desktop fixture [source read][ad-app]; APG [docs][apg]; UT = UI Testing Playground [source read][uitap-views].
CW, APG and UT pages run in Safari and Chrome, and CW also in Electron. "-" = no ready source found.

| Kind of control | AppKit | SwiftUI | Web (Safari, Chrome) | Electron |
|---|---|---|---|---|
| Button, counter | CA counter | CS counter, AD | CW counter, UT Click | CW |
| Double and right click | CA click_target | CS (right click is a known limit), PB | CW click_target | CW |
| Text, secure, multiline | CA text_input | AD, PB | CW editor, UT TextInput, ClearInput | CW |
| Keys and hotkeys | CA save_sheet (Return, Esc) | PB keyboard | CW keyboard_task | CW |
| Checkbox, radio, switch | CA checkable_controls | CS, AD, PB | CW, APG | CW |
| Popup, combo, autocomplete | CA popup_select | AD Picker | APG combobox, UT Select | CW combo_box |
| Slider, stepper, spinner | CA slider | AD, PB | APG slider, spinbutton | CW slider |
| Context menu, menu button | CA context_menu | CS context_menu, menu_button | APG menu button | - |
| Menu bar | CA ns_menubar (listed only) | AD, PB menus | APG menubar (in-page) | - |
| Sheet, dialog, popover, file panel | CA save_sheet | CS popover, AD sheet, PB Open/Save | APG dialog, UT Alerts, Upload | - |
| List, table, tree | Apple sample (raw) | AD list, disclosure | APG grid, treegrid, treeview; UT DynamicTable | - |
| Tabs, toolbar, disclosure | BL MB-10 toolbar | AD TabView | APG tabs, toolbar, accordion | - |
| Drag and reorder | BL MB-09 | AD DragCanvas, PB | CW drag_task, APG rearrangeable listbox | CW |
| Scroll, nested scroll | CA scroll_target | CS, PB | CW, UT Scrollbars, ScrollToClick | CW |
| Date and colour picker | - | PB | APG date picker | - |
| Iframe, shadow DOM, canvas | - | - | guinea-pig, UT Frames, ShadowDom | - |
| Second window, popup window | - | PB multiple windows | CW child_window | CW |

Run rows again under each situation below.

| Situation | Ready-made source | End state read from |
|---|---|---|
| Window behind the owner's work | cua background lane [docs][cua-mx]; AD `NO_ACTIVATE` [source read][ad-app] | Focus and z-order sentinel [docs][cua-mx] |
| Owner types at the same time | cua-driver-bench background condition: a front window types 1 character a second [docs][cdb-r] | That window's text |
| Minimized, hidden app, other Space, full screen | PB window fixtures [docs][pb-readme]; cua minimized launch [docs][cua-mx]; the rest is ours | PB log, fixture state |
| Busy page (clock, live updates) | the-internet "Live Updates", name only [source read][ti-list] | Page state |
| Slow or delayed result | UT ClientDelay, LoadDelay, Ajax, AutoWait, ProgressBar [source read][uitap-views]; AD delayed enable and text [source read][ad-app] | Page or app state |
| Moving target | Playwright animating button [source read][pw-anim]; UT Animation [source read][uitap-views] | `window.clicked`, page state |
| Covered control, overlay | UT Overlapped, HiddenLayers [source read][uitap-views]; APG autocomplete list [docs][apg]; BL IR-02, IR-04 [docs][cdb-t] | Page state, event log |
| Vanishing or replaced control | the-internet "Disappearing Elements", "Stale Element" [source read][ti-list]; AD removable element, ref churn [source read][ad-app] | Page or app state |
| Same name twice, changing ID | UT DynamicID, ClassAttr [source read][uitap-views]; AD twin buttons [source read][ad-app] | Which one got the click |
| Disabled, or acted but returned an error | CA disabled_control, erroring_toggles (opt-in) [source read][cua-sc] | State label |
| Unexpected prompt mid-task | BL IR-01 to IR-04 [docs][cdb-t] | Event log |
| Wait for text | UT VerifyText, Nbsp [source read][uitap-views] | Page state |

For web pages in the background, one project reports that they ignore `CGEventPostToPid` events [claim][qc], another that it fails on Chromium web content [claim][os]. Run every web cell both behind and in front.

## Gaps

"Gap" means none of the sources opened here covers it, not that nothing exists.

- Browser chrome as an engine test: close, open, switch, move Safari tabs; address-bar suggestions. MacAgentBench has a safari folder [source read][mab-tasks], but it needs a VM and a model [docs][mab].
- A clock changing during every step: only a page name [source read][ti-list]; a one-line ticker of our own settles it.
- A wait for text that arrives cut short or in pieces.
- Every control under every window state: the cua matrix defines no general occluded case [docs][cua-mx].
- Native AppKit: checked table and outline, toolbar overflow, split divider, tabs, token field, NSComboBox, date and colour picker.
- Native moving or vanishing controls, and native autocomplete lists covering a button.
- IME and non-Latin input, emoji, locked or sleeping screen, secure input mode, system permission prompts.
- Property-based or fault-injection testing for native macOS. [Quickstrom][qs] is property-based testing for web apps, with fault injection named as future work [claim][qs].

## Not found / not checked

- Not found in one search: a published macOS conformance suite for background input, Safari tabs, file dialogs, IME or minimized windows [claim][qc].
- Not found: an Apple sample with every AppKit or SwiftUI control. Apple's UIKit Catalog is Catalyst based [claim][uik].
- Not checked: whether any fixture builds or runs on macOS 15.6 on an M1 with 8 GB.
- Not checked: the cua Tk canvas fixture, Flutter galleries, the behaviour behind the-internet page names.
- Not checked: individual task files of the VM benchmarks (folder names and summaries only); the macOSWorld paper was read in part.
- Not checked: whether OSWorld 2.0 has macOS tasks.
- The public uitestingplayground.com failed the fetch tool's certificate check; serve the source locally.
- GitHub folder listings may be truncated, so file counts are lower bounds.

[cua-fx]: https://github.com/trycua/cua/tree/main/libs/cua-driver/tests/fixtures
[cua-fxr]: https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/tests/fixtures/README.md
[cua-sc]: https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/tests/fixtures/shared/scenarios.json
[cua-web]: https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/tests/fixtures/shared/web/index.html
[cua-mx]: https://github.com/trycua/cua/blob/main/libs/cua-driver/docs/test-matrix.md
[cua-run]: https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/tests/runners/macos-lume/README.md
[cua-lic]: https://raw.githubusercontent.com/trycua/cua/main/LICENSE.md
[cuab]: https://github.com/trycua/cua/blob/main/libs/cua-bench/README.md
[cdb]: https://github.com/trycua/cua/tree/main/libs/cua-driver-bench
[cdb-r]: https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver-bench/README.md
[cdb-t]: https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver-bench/automated-eval/macos_bench/TASKS.md
[ad]: https://github.com/lahfir/agent-desktop
[ad-e2e]: https://raw.githubusercontent.com/lahfir/agent-desktop/main/tests/e2e/README.md
[ad-sc]: https://github.com/lahfir/agent-desktop/tree/main/tests/e2e/scenarios
[ad-app]: https://raw.githubusercontent.com/lahfir/agent-desktop/main/tests/fixture-app/AgentDeskFixture.swift
[pb-readme]: https://raw.githubusercontent.com/openclaw/Peekaboo/main/Apps/Playground/README.md
[pb-dir]: https://github.com/openclaw/Peekaboo/tree/main/Apps/Playground
[pb-plan]: https://raw.githubusercontent.com/openclaw/Peekaboo/main/docs/testing/tools.md
[pb-lic]: https://raw.githubusercontent.com/openclaw/Peekaboo/main/LICENSE
[ap]: https://github.com/appium/appium-mac2-driver
[ap-dir]: https://github.com/appium/appium-mac2-driver/tree/master/test/functional
[ap-int]: https://raw.githubusercontent.com/appium/appium-mac2-driver/master/test/functional/interaction-e2e.test.ts
[mw]: https://github.com/showlab/macosworld
[mw-tasks]: https://github.com/showlab/macosworld/tree/master/tasks
[mw-paper]: https://arxiv.org/html/2506.04135v4
[ma]: https://github.com/MacPaw/MacArena
[ma-tasks]: https://github.com/MacPaw/MacArena/tree/main/evaluation_examples/macarena
[ma-paper]: https://arxiv.org/html/2606.06560v1
[mab]: https://github.com/JetAstra/MacAgentBench
[mab-tasks]: https://github.com/JetAstra/MacAgentBench/tree/main/tasks
[osw-site]: https://osworld-v2.xlang.ai/
[osw]: https://github.com/xlang-ai/OSWorld-V2
[ss]: https://github.com/huggingface/screensuite
[osu]: https://github.com/agentsea/osuniverse
[as]: https://github.com/ltzheng/agent-studio
[uitap]: https://github.com/inflectra/ui-test-automation-playground
[uitap-views]: https://github.com/Inflectra/ui-test-automation-playground/tree/master/views
[ti]: https://github.com/saucelabs/the-internet
[ti-list]: https://the-internet.herokuapp.com/
[apg]: https://www.w3.org/WAI/ARIA/apg/example-index/
[apg-t]: https://github.com/w3c/aria-practices/tree/main/test/tests
[apg-b]: https://raw.githubusercontent.com/w3c/aria-practices/main/test/tests/button_button.js
[apg-lic]: https://raw.githubusercontent.com/w3c/aria-practices/main/LICENSE.md
[gp]: https://github.com/webdriverio/guinea-pig
[pw]: https://github.com/microsoft/playwright/tree/main/tests/assets/input
[pw-anim]: https://raw.githubusercontent.com/microsoft/playwright/main/tests/assets/input/animating-button.html
[pw-repo]: https://github.com/microsoft/playwright
[apple]: https://developer.apple.com/library/archive/navigation/
[cat]: https://github.com/steventroughtonsmith/CatalystControlsGallery
[qt]: https://doc.qt.io/qt-6/qtwidgets-gallery-example.html
[sw]: https://github.com/jalian-systems/swingset3
[uik]: https://developer.apple.com/documentation/uikit/uikit-catalog-creating-and-customizing-views-and-controls
[qc]: https://github.com/TyronNA/quietclick
[os]: https://github.com/osaurus-ai/osaurus-macos-use
[qs]: https://docs.quickstrom.io/en/latest/faq.html
