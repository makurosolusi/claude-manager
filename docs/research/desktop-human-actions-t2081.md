# What a person does on a Mac, and how agent tools offer it (T-2081, #386)

Accessed 2026-12-29. Source keys [Sn] are listed in (e). Pages were read through a summarising fetcher, so re-check exact identifiers before copying them into code.
Tools: **AN** Anthropic `computer_toolset_20260801` · **OA** OpenAI `computer` (also Microsoft Foundry) · **GG** Gemini desktop · **MS** Microsoft Fara-7B · **UT** UI-TARS · **AS** Agent S3 · **CUA** cua-driver · **OCU** max1874/open-computer-use (small new Mac agent). Peekaboo and agent-desktop were already read by the requester and are not repeated here.

## (a) Conclusions

- The common core is click, double, right, move, drag, scroll, type, key chord, wait and screenshot. Exceptions: MS has no drag; UT and AS have no separate move [S1-S6].
- Against that core, our tool (as described in the task) lacks or limits: middle and triple click, modifier-click, mouse down/up, holding a key, drag to another window or program. AN and GG offer nearly all of these as primitives; neither has a gesture action [S1, S3].
- Many hard Mac actions have a semantic route that needs no pointer: select text (`AXSelectedTextRange`), move and size windows (`AXPosition`, `AXSize`, `AXMinimized`), menus by path, set, increment or decrement values, clipboard [S7, S8, S36].
- Some things have no good route. Pinch, rotate and swipe have no public `CGEventType` [S9]. Native drag-and-drop, hover and tooltips did not work on a background window in cua's tests on macOS 26.5.2; they need the real pointer [S10, S11].
- No source read publishes failure rates per action type. The evidence is per task category: multi-program work and media (precise dragging) are worst [S12].
- "OSWorld-MAC" was not found. The macOS benchmarks found are macOSWorld [S12], MacAgentBench [S13] and MacArena [S14].
- Microsoft Copilot Studio's computer use is Windows only and publishes no action list [S37]; Foundry lists the OA actions [S38].

## (b) Actions

"Not confirmed" means I did not read proof. A technique without a tool name is the suggested route.

| Action | People do it for | Offered by | Best known technique | Source |
|---|---|---|---|---|
| Screenshot | seeing | AN, OA, GG; loop input for the others | elements plus picture (ours) | S1-S3 |
| Zoom into the picture (only AN) | reading small text | AN `zoom(region)` | full-resolution crop, coordinates unchanged | S1 |
| Read pointer position (only AN) | orientation | AN `cursor_position` | pointer query | S1 |
| Click | press, place caret | AN, OA, GG, MS, UT, AS, CUA, OCU | element press (`AXPress`), else pointer event | S1-S6, S8, S36, S39 |
| Double click | open, select word | AN, OA, GG, UT, AS `num_clicks`, CUA `count` | click count on the event | S1-S3, S5, S6, S8 |
| Triple click | select paragraph | AN, GG | click count 3 | S1, S3 |
| Right / Control-click | context menu | AN, OA, GG, UT, AS, CUA | `AXShowMenu`, else right button | S1-S3, S5, S6, S8, S36 |
| Middle click | open/close tab | AN, GG `middle_click`; OA `button:"wheel"`; AS `button_type` (middle not confirmed) | `otherMouseDown/Up`; cua background middle click failed in 0.34.0, fix proposed | S1-S3, S6, S9, S16 |
| Back/forward mouse buttons | history | OA Docker helper only | on Mac use ⌘[ and ⌘] | S2, S17 |
| Modifier-click / modifier-drag | multi-select, copy, alias, new tab | AN `text`, OA `keys`, AS `hold_keys`, CUA `modifier` | set modifier flags explicitly on every event (a stuck Control turned clicks into Control-clicks) | S1, S2, S6, S8, S17, S18 |
| Move / hover | tooltips, hover toolbars | AN, OA, GG, MS, CUA `hover` | real pointer in front; no background route found | S1-S4, S8, S11 |
| Press and hold (down, wait, up) | spring-loaded folders, long-press menus | AN, GG; Voice Control "Click and hold" | down, wait, up as separate events | S1, S3, S19 |
| Drag inside a window | move, draw, resize, reorder | AN, OA (`path`), GG, UT, AS, CUA (`path`), OCU (front only); not MS | interpolated path with `mouseDelta` fields set (single bug report) | S1-S6, S8, S20, S39 |
| Drag between programs, files, onto Dock | attach, open with, import | same primitives; success not promised | front only, real pointer, HID tap; native drag sessions follow the hardware pointer | S10, S11, S20, S21 |
| Scroll, all four directions | reading | AN, OA, GG, MS, UT, AS (`shift` = horizontal), CUA; OCU up/down | `scrollWheel` event; AN also takes modifiers | S1-S6, S8, S9, S39 |
| Zoom the content | documents, maps | no desktop tool read has a pinch action | ⌘+ / ⌘- ; ⌘-scroll where the program supports it (not confirmed); no public pinch event | S1, S9, S17 |
| Rotate, swipe, Force Click | photos, look up | none found | pinch/rotate/swipe: no `CGEventType`. Force Click synthesis not confirmed | S9, S22 |
| Type text | writing | all | keystrokes or set value; then read the value back | S1-S6, S8 |
| Emoji and other alphabets | writing | AS pastes Unicode; OCU `PASTE_TEXT`; others `type` | paste through clipboard, restore it after; ⌃⌘Space viewer, ⌃Space input source | S6, S17, S39 |
| Key chord | commands | AN `key`, OA `keypress`, GG `hotkey`, MS `key`, UT (max 3 keys), AS `hotkey`, CUA `press_key`, OCU `KEY_CHORD` | key events with flags | S1-S6, S8, S39 |
| Repeat a key | step through items | AN `repeat` 1-100 | loop | S1 |
| Hold a key | games, push-to-talk | AN `hold_key(duration<=300 s)`, GG `key_down/up`; cliclick `kd/ku` (modifiers only) | keyDown, wait, keyUp with guaranteed release | S1, S3, S23 |
| Hold keys, press a sequence | app switcher, ⌘Tab twice | AS `hold_and_press` | flags stay down across presses | S6 |
| Select a piece of text | edit, copy, format | AS `highlight_text_span(start, end)`, OCU `SELECT_TEXT`; Voice Control "Select <phrase>" | set `AXSelectedTextRange`; some apps accept and ignore it, so read back; else click + Shift-click | S6, S7, S19, S24, S39 |
| Choose several files or rows | move, delete, attach | via modifier-click or drag; OCU `SELECT` (multi-select not confirmed) | ⌘-click (separate), Shift-click (run), drag box; `AXSelectedRows`/`AXSelectedChildren` exist, settability not confirmed | S7, S25, S39 |
| Slider, stepper, checkbox | settings | CUA `set_value` | `AXValue` within `AXAllowedValues`, `AXIncrement`/`AXDecrement`; arrows move sliders | S7, S8, S17, S36 |
| Date picker, colour well | calendar, styling | nothing dedicated | not found: no sourced technique; `AXPick`/`AXConfirm` exist | S8, S36 |
| Choose a menu command by path | any command | CUA `invoke_menu`, OCU `MENU` | walk `AXMenuBar` by title path | S7, S8, S39 |
| Clipboard read/write | move data, files, images | CUA `clipboard_read/write` (text, image path, file URL) | pasteboard API; no keystrokes | S8 |
| Switch / open program | start work | AS `switch_applications`, `open`; CUA `launch_app` (background) | launch API; AS uses ⌘Space + name + Return | S6, S8 |
| Another window of same program | compare, copy across | keys ⌘\` | `AXWindows`, then `AXRaise` | S7, S17, S36 |
| Move / size a window | arrange | CUA `set_window_frame` (read back to verify) | set `AXPosition`, `AXSize` | S7, S8 |
| Minimise, close, zoom | tidy | keys ⌘M, ⌘W | `AXMinimized`; press `AXCloseButton`, `AXZoomButton` | S7, S17 |
| Tile windows | side by side | no tool action found | Fn⌃F, Fn⌃C, Fn⌃arrows, Fn⌃R; corners have no shortcut | S26 |
| Full screen / Split View | focus | keys ⌃⌘F | `AXFullScreen` is used by xa11y but is not in the 11.3 SDK header read (only `AXFullScreenButton`) | S7, S17, S24 |
| Switch Space / Mission Control | separate work | keys ⌃←/→, ⌃↑ | keys. Hammerspoon drives Mission Control through Dock accessibility plus private APIs | S27, S28 |
| Move a window to another Space, add a Space | organise | none of the agent tools read | drag in Mission Control. yabai: window move works with SIP on (v7.1.25, secondary source); creating/destroying Spaces needs SIP partly off | S27, S29 |
| Menu bar icons, Control Centre | Wi-Fi, sound, status apps | none has a dedicated action | `AXExtrasMenuBar`; Fn-C, ⌃F8. On macOS 27 reports say items moved to `com.apple.MenuBarAgent` and third-party menus may not stay open | S7, S17, S30 |
| Dock | open, switch, force quit, add, reorder, remove | none has a dedicated action | Dock accessibility items; Fn-A or ⌃F3, arrows, Return. `AXApplicationDockItem` not confirmed | S17, S21 |
| Spotlight | find, launch | keys only | ⌘Space, type, Return | S6, S17 |
| Notification banners | read, act, clear | none has an action | accessibility of `com.apple.notificationcenterui`; tree is private, verified only on macOS 14-15 | S31 |
| Open and save panels (other process) | pick or name a file | no dedicated action | CUA lists them as layer-8 panel windows when no pid is given. Go-to-folder ⇧⌘G inside a panel not confirmed | S8, S17 |
| Wait | loading | AN, OA, GG, MS, UT, AS, OCU | better: wait for a condition (ours to design) | S1-S6, S39 |
| Batch several actions | speed | AN several calls, OA `actions[]`, CUA `run_steps` (64 steps, 60 s) | stop at first failure and say what was skipped | S1, S2, S8 |

**Nobody offers on macOS (as far as read):** trackpad gestures (no public event type [S9]); background native drag-and-drop, hover and tooltips (the window server follows the hardware pointer [S10, S11]). Power button and Touch ID actions, password fields and the login screen: not researched, not confirmed.

## (c) 40 everyday tasks

Tasks come from the source; the "actions needed" column is my reading of them.

| # | Task | Actions needed | Src |
|---|---|---|---|
| 1 | Change a choice in a Numbers project | see, click, pick from menu | S12 |
| 2 | Rename the startup disk | click icon, Return, type | S12 |
| 3 | New slide in 4:3 shape | menu, template chooser, click | S12 |
| 4 | Pages document with two tables | menu, click, repeat | S12 |
| 5 | Create a restricted guest account | settings navigation, check, type | S12 |
| 6 | Sort documents and images into two folders | new folder, multi-select, drag | S12 |
| 7 | Append a line to a note | open, caret to end, type | S13 |
| 8 | New document from a template | double click template, type | S13 |
| 9 | Save a Smart Folder of recent PDFs | shortcut, pop-ups, save panel | S13 |
| 10 | Bookmarks folder with several pages | menu, bookmark or drag, type | S13 |
| 11 | Note tomorrow's weather in a file | read, open editor, type, save | S13 |
| 12 | Copy, cut, paste between programs | select, chord, switch program | S17 |
| 13 | Undo and redo | chord | S17 |
| 14 | Find and step through matches | ⌘F, type, ⌘G | S17 |
| 15 | Hide, minimise, quit programs | chord | S17 |
| 16 | Force quit a frozen program | ⌥⌘Esc or Dock Control-click | S17, S21 |
| 17 | Take or record a screenshot | chord, drag a region | S17 |
| 18 | Insert an emoji or symbol | ⌃⌘Space, search, click | S17 |
| 19 | Change input language | ⌃Space | S17 |
| 20 | Switch programs and windows | ⌘Tab (hold), ⌘\` | S17 |
| 21 | New folder from selected files | multi-select, ⌃⌘N | S17 |
| 22 | Move to Trash and empty it | select, ⌘Delete, ⇧⌘Delete, confirm | S17 |
| 23 | Preview a file | select, Space | S17 |
| 24 | Go to a folder by path | ⇧⌘G, type, Return | S17 |
| 25 | Copy or alias a file by dragging | ⌥ or ⌥⌘ drag | S17 |
| 26 | Move a file to another disk | ⌘ drag | S17 |
| 27 | Lock screen or log out | chord, confirm | S17 |
| 28 | Select separate or consecutive files | ⌘-click, Shift-click, drag box | S25 |
| 29 | Open a file with a chosen program | drag file onto Dock icon | S21 |
| 30 | Keep, reorder or remove Dock items | drag; drag out and hold until "Remove" | S21 |
| 31 | Add a Space and switch to it | Mission Control, click, ⌃←/→ | S27 |
| 32 | Move a window to another Space | drag and hold at screen edge | S27 |
| 33 | Two windows side by side | Fn⌃⇧arrows, or Split View | S26, S27 |
| 34 | Restore a tiled window | Fn⌃R | S26 |
| 35 | Open Control Centre or notifications | Fn-C, Fn-N, or two-finger edge swipe | S22, S32 |
| 36 | Search Spotlight for something | ⌘Space, type, choose result | S19 |
| 37 | Replace a phrase and make it bold | select phrase, type, ⌘B | S19 |
| 38 | Drag one item onto another | drag by element | S33 |
| 39 | Zoom into a page or PDF | pinch or ⌘+ | S17, S22 |
| 40 | Work the screen by keyboard only | Tab, arrows, Space, Tab-F, Tab-W | S32 |

## (d) What fails most, and the known cure

macOSWorld averages (2025 paper, older models) [S12]: overall 16.7%, multi-program 3.7%, media 12.8%, file management 19.0%, system programs 19.2%, system and interface 19.9%, productivity 21.4%.

| Failure | Evidence | Cure ("proposed" = mine, not from a source) |
|---|---|---|
| Imprecise drag; stray drag selects extra files | S12 | proposed: drag from element to element, verify the selection before going on |
| Click in the wrong place; mirrored (Arabic) layouts | S12 | proposed: act on elements, not coordinates |
| Right-click on an item instead of empty space; click on already selected text corrupts a name | S12 | proposed: report what is under the point and what changed |
| Multi-step and multi-program work | S12 | proposed: keep a checklist and verify each step |
| Text does not reach the intended field; template choosers, nested menus, segmented controls | S13 (search extract, medium confidence) | proposed: read the value back; menu by path [S8] |
| Target moves while the model thinks (pop-up) | S34 | proposed: re-find the element just before acting |
| Background drag or hover silently does nothing | S11 | detect the drag session, then refuse, or take the front briefly and restore [S10] |

Current level: MacAgentBench (June 2026) Claude Opus 4.6 scores 39.2% with a plain GUI loop and 73.7% with OpenClaw, mostly thanks to skills [S13]. OSWorld 2.0 (not Mac specific): Opus 4.8 completes 20.6% (54.8% partial) [S34]. **Conflict:** secondary pages report 44.3% (Opus 5) and 72.6% (GPT-6 Astra) [S35]; not confirmed against the official leaderboard.

## Appendix: Apple's lists

**Voice Control.** Apple's page [S33] gives examples only; the full list sits in System Settings > Accessibility > Voice Control > Commands (**not found on the web**). Apple's groups: general (Open, Scroll, Click, Press, move cursor by pixels, start/stop listening, Show commands); labels (names, numbers, text numbers); grid (screen or window, drill down); "Drag X to Y"; modes (dictation, spelling, command, swift); text editing (delete, uppercase, replace); VoiceOver.
Fuller list, third party from **2020**, not confirmed for macOS 27 [S19]:
- Navigation: open, quit, hide a program; new, open, save; close and minimise window; click name; open and close menu; previous/next field; find; Spotlight search and results; show/hide keyboard; back/forward; new/close tab; zoom in/out; sleep, wake.
- Pointer: numbers and grid; click, double, triple; long press; click and hold, release; drag N to N; start drag, drop; zoom at N; move cursor up/down/left/right by pixels.
- Dictation: text, emoji by name, date, Return, Escape, add vocabulary.
- Selection: that, all, phrase; previous/next or N of character, word, sentence, paragraph, line; extend selection forward/back; deselect.
- Text navigation: move by those units; to start/end of word, sentence, paragraph, line, selection; before/after a phrase; scroll up, down, to top, to bottom.
- Editing: replace, insert before/after, correct, undo, redo, cut, copy, paste, capitalise, lowercase, uppercase, bold, italic, underline.
- Deletion: that, all, phrase, previous/next or N of each unit.

**Trackpad** [S22]: tap, two-finger secondary click, smart zoom, scroll, pinch, rotate, swipe pages, Notification Centre, three-finger drag, look up, show desktop, Apps, Mission Control, App Exposé, swipe full-screen apps. **Magic Mouse:** secondary click, scroll, smart zoom, Mission Control, swipe apps and pages.
**Full Keyboard Access** [S32]: Tab/Shift-Tab, Space, arrows, ⌃Tab, Tab-F search, Tab-W windows, Tab-A programs, Tab-C pointer to focus, Tab-H help, Fn⌃F2 menu bar, Fn-A Dock, Fn-C, Fn-N, ⌃⌥⌘P pass-through.
No dedicated Apple page for the menu bar, Control Centre or Finder was opened; they are covered only through [S17, S21, S25, S32].

## (e) Sources (all accessed 2026-12-29)

Confidence: H = official page or code read; M = secondary source, search extract or single report; L = old or unverified.

| Key | Date / version seen | Conf. | URL |
|---|---|---|---|
| S1 | toolset 20260801 (first 100k of 122k chars) | H | https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool |
| S2 | sample model gpt-6.2-sol, undated (partly read) | H | https://developers.openai.com/api/docs/guides/tools-computer-use-integration |
| S3 | Gemini 3.x and 4, undated | H | https://aistudio.google.com/docs/computer-use |
| S4 | 2025-11; no newer version found | M | https://huggingface.co/microsoft/Fara-7B ; no drag: https://arxiv.org/html/2511.19663v1 |
| S5 | main branch, prompt `COMPUTER_USE_DOUBAO` | H | https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/prompt.py |
| S6 | main branch | H | https://raw.githubusercontent.com/simular-ai/Agent-S/main/gui_agents/s3/agents/grounding.py |
| S7 | MacOSX 11.3 SDK header (mirror) | H, old | https://raw.githubusercontent.com/phracker/MacOSX-SDKs/master/MacOSX11.3.sdk/System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/HIServices.framework/Versions/A/Headers/AXAttributeConstants.h |
| S8 | current docs, undated | H | https://cua.ai/docs/cua-driver/reference/mcp-tools |
| S9 | current docs | H | https://developer.apple.com/documentation/coregraphics/cgeventtype |
| S10 | cua PRs 5309, 5481 (search extract; state not checked) | M | https://github.com/trycua/cua/pull/5309 ; https://github.com/trycua/cua/pull/5481 |
| S11 | opened 2026-11-08; closed unmerged as stale 2026-12-25; test report | M | https://github.com/trycua/cua/pull/6957 |
| S12 | arXiv v4, 2025 paper (partly read) | H | https://arxiv.org/html/2506.04135v4 |
| S13 | 2026-06, v1 (partly read) | H | https://arxiv.org/html/2606.22557v1 |
| S14 | 2026-06, 421 tasks, 50 programs (list not given); actions include MOUSE_DOWN/UP, KEY_DOWN/UP | H | https://arxiv.org/html/2606.06560v1 |
| S16 | driver 0.34.0, macOS 15.7.9 | M | https://github.com/trycua/cua/pull/4914 |
| S17 | 2026-09-14 | H | https://support.apple.com/en-us/102650 |
| S18 | cua PR 5051 | M | https://github.com/trycua/cua/pull/5051 |
| S19 | 2020-12-29 | L | https://www.tempertemper.net/blog/voice-control-for-macos-commands-cheatsheet |
| S20 | issue 53, single report | M | https://github.com/iFurySt/open-computer-use/issues/53 |
| S21 | undated | H | https://support.apple.com/guide/mac-help/use-the-dock-mh35859/mac |
| S22 | undated | H | https://support.apple.com/en-us/102482 |
| S23 | master | H | https://github.com/BlueM/cliclick |
| S24 | undated; the ignored write is from a terminal app | M | https://xa11y.dev/reference/platform-details/ ; https://github.com/kingb/ember/pull/23 |
| S25 | search extract | M | https://support.apple.com/guide/mac-help/select-items-mchlp1378/mac |
| S26 | undated | H | https://support.apple.com/guide/mac-help/mac-window-tiling-icons-keyboard-shortcuts-mchl9674d0b0/mac |
| S27 | undated | H | https://support.apple.com/guide/mac-help/work-in-multiple-spaces-mh14112/mac |
| S28 | master | H | https://raw.githubusercontent.com/Hammerspoon/hammerspoon/master/extensions/spaces/spaces.lua |
| S29 | 2026 vendor posts, not verified | L | https://shiftplus.app/blog/macos-spaces-without-disabling-sip/ ; https://chainyourmac.com/yabai-without-sip |
| S30 | macOS 27 reports | M | https://github.com/milan-elsen/mac-menubar-manager/pull/8 ; https://github.com/stablebox/StableBar/issues/372 |
| S31 | verified on macOS 14-15 | M | https://github.com/ahabman/macos-notification-keys |
| S32 | undated | H | https://support.apple.com/guide/mac-help/use-full-keyboard-access-mchlc06d1059/mac |
| S33 | undated | H | https://support.apple.com/guide/mac-help/use-voice-control-commands-mh40719/mac |
| S34 | 2026-06, v1 (partly read) | H | https://arxiv.org/html/2606.29537v1 |
| S35 | search extracts | L | https://snorkel.ai/leaderboard/os-world-2-0/ ; https://miraflow.ai/blog/osworld-2-explained-computer-use-agent-benchmark-2026 |
| S36 | MacOSX 11.3 SDK header (mirror) | H, old | https://raw.githubusercontent.com/phracker/MacOSX-SDKs/master/MacOSX11.3.sdk/System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/HIServices.framework/Versions/A/Headers/AXActionConstants.h |
| S37 | updated 2026-12-05 | H | https://learn.microsoft.com/en-us/microsoft-copilot-studio/computer-use |
| S38 | updated 2026-12-08 | H | https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/computer-use |
| S39 | README, December 2026; no commit date seen | M | https://github.com/max1874/open-computer-use |

Pages not used: https://arxiv.org/pdf/2606.22557 (PDF text unreadable; HTML used instead). https://ai.google.dev/gemini-api/docs/computer-use redirects to S3. Other new open agents seen only in search results (Skyfall, DeskDive, OpenComputer, Desksteer) were not examined.
