# T-2140: Claude in Chrome from a Claude Agent SDK host on a Mac

Accessed 2026-12-28, public pages only, nothing run or tested. Marks: [M] maker's claim, [3P] third party, [S] seen only in a search summary.
Issue texts were read through a page summariser: wording without quote marks is a paraphrase. Claude in Chrome only, not computer use, the desktop Browser pane or Chrome DevTools MCP.

| Question | Answer | Confidence | Link (date) |
|---|---|---|---|
| 1. Works in Agent SDK / `-p`? | Yes by user reports; not documented by Anthropic for the SDK | Medium | [#106877][i106877] (2026-11-03) [3P] |
| 2. Host can judge each step? | Yes by the generic mechanism (use PreToolUse); not shown for Chrome tools | Medium | [SDK permissions][sp] (undated) [M] |
| 3. User effort | Install, sign in, `/login`; Chrome running; site prompts | High (banner not found) | [Chrome docs][c] (undated) [M] |
| 4. Plans and logins | Paid claude.ai plan with `/login`; no API key, no long-lived token | High | [Chrome docs][c] (undated) [M] |
| 5. Behind other windows? Takes focus? | Not documented; reports show failures in hidden tabs and focus grabs | Low to medium | [#106407][i106407] (2026-10-31) [3P] |
| 6. Open macOS problems | Resume loses Chrome, disconnects, wrong browser, active tab replaced | Medium | section 6 |
| 7. Not published | SDK support, full tool list, banner, covered/minimised/Space behaviour | - | section 7 |

## 1. SDK and `-p`
- The docs name two surfaces: "browser automation capabilities from the CLI or the VS Code extension" ([Chrome docs][c], undated) [M]. No sentence there says the SDK or `-p` is supported or unsupported.
- The [TypeScript reference][ts] (undated) lists `extraArgs` as "Additional arguments". No "chrome" in characters 0 to 300000 of 350429; the rest was not read [M].
- For the SDK: "Claude in Chrome works fine in the same SDK sessions, so only computer use is missing." ([#106877][i106877], open, 2026-11-03) [3P].
- [#116657][i116657] (open, 2026-12-12) [3P] reproduces with `claude -p --chrome`: a new session connects.
- How to switch on: `extraArgs: { chrome: null }`, which passes `--chrome` (third-party projects, among them [crow #1682][crow] and [t3code #47495][t3], undated) [3P][S].
- Without the flag, `-p` sessions get no `mcp__claude-in-chrome__*` tools and the saved "enabled by default" setting is not applied (among them [Bean #215][bean], [harness #88][har], undated) [3P][S].
- Warning: `--resume` drops the Chrome server; 2.1.337 resumed correctly, 2.1.340 and 2.1.346 usually did not (this Mac's 2.1.345 lies between, not tested there). SDK hosts that resume lose Chrome for the session ([#116657][i116657], 2026-12-12) [3P].
- The SDK runs its bundled binary unless `pathToClaudeCodeExecutable` is set ([reference][ts], undated) [M], so its version may differ from 2.1.345.

## 2. Judging each step
- Hooks run first. "A hook can deny the call outright or pass it on." ([SDK permissions][sp], undated) [M].
- `canUseTool` is not called for calls already approved by allow rules or the permission mode ([SDK permissions][sp], undated) [M].
- In auto and bypass modes "Claude Code can run most browser actions without asking you." ([Chrome docs][c], undated) [M]. So a gate belongs in a PreToolUse hook.
- In auto mode, when the classifier approves a call, the extension can skip its own site check (same page) [M].
- `browser_batch` carries several actions in one call (same page) [M], so the gate must inspect each action inside it.
- A deny rule on `mcp__claude-in-chrome` removes the tools (same page) [M].
- Full tool list: not published; the docs say to run `/mcp` and view tools. Names seen: `tabs_context_mcp`, `browser_batch` ([docs][c]); `javascript_tool`, `computer`, `read_page`, `select_browser`, `switch_browser`, `list_connected_browsers`, `tabs_close_mcp` (issues) [3P][S]. One report counts 22 tools [3P][S].

## 3. What the user does and sees
1. Once: install the extension (1.0.36 or later), sign in with the same claude.ai account and organisation as Claude Code, grant its browser permissions ([Chrome docs][c]; [get started][gs], both undated) [M].
2. Once: `/login` in Claude Code. Chrome may need one restart to read the native messaging host file ([Chrome docs][c], undated) [M].
3. Once, interactive CLI: an introduction dialog ([Chrome docs][c], undated) [M]. Whether an SDK session shows or skips it: not found.
4. Each time: Chrome is running; Claude opens new tabs in a tab group; a login page or CAPTCHA pauses for the user ([Chrome docs][c], undated) [M].
5. Each new site: "Allow this action", "Always allow actions on this site" or "Decline". Some actions ask in every mode ([permissions guide][pg], 2026-11-18) [M].
6. With two connected browsers and none chosen, Claude asks which; a JavaScript dialog blocks commands until dismissed ([Chrome docs][c], undated) [M].
- Browser banner (for example "is debugging this browser"): not found. The extension does use the `debugger` permission ([get started][gs], undated) [M].

## 4. Plans and logins
- Work: Pro, Max, Ultra, Team, Enterprise, signed in with `/login` ([Chrome docs][c]; [get started][gs], undated) [M].
- Do not work: API key; long-lived token from `claude setup-token`; Bedrock, Google Cloud, Foundry; WSL; zero-data-retention organisations. HIPAA Enterprise: off by default ([Chrome docs][c], undated) [M]. Free plan: not among the paid plans.
- A custom `ANTHROPIC_AUTH_TOKEN` can stop the tools registering ([get-bb #4707][bb], undated) [3P][S].
- Conflict on browsers: [Chrome docs][c] list Edge, Brave, Arc, Vivaldi, Opera; [get started][gs] says other Chromium browsers are not supported (both undated) [M].

## 5. Covered, minimised, other Space, focus
Documented [M]:
- "Browser actions run in a visible Chrome window in real time." ([Chrome docs][c], undated)
- It "keeps working even when you switch tabs (as long as Chrome is open)." ([get started][gs], undated)
- Covered window, minimised window, other Space, bringing Chrome to the front: not found.

Reported [3P] (the reports disagree: some see tabs stay hidden, others see focus taken):
- [#97751][i97751] (open, 2026-09-28, macOS): session tabs are made in the background and never activated; screenshots return blank or half drawn while reporting success.
- [#106407][i106407] (open, 2026-10-31, Windows): covered or minimised, paste reports success but does nothing; screenshots in hidden tabs time out.
- [#89148][i89148] (open, 2026-08-24, Windows): tab and navigation calls pull Chrome into focus and take keyboard input.
- [#39696][i39696] (undated, macOS): focus taken on every call; related reports were mostly closed as duplicates [S]. A fix was claimed in [#39707][i39707] (undated) [S]; not verified.
- [#101959][i101959] (undated, macOS): each screenshot opens Preview.app, which takes focus [S]; state not checked.
- Other Space: only a fork's copy of a desktop-app report ([fork #2932][fork], undated) [S]; weak.

## 6. Problems on macOS, October to December 2026 [3P]
| Problem | Issue | Date | State |
|---|---|---|---|
| `--resume` drops Chrome tools (platform not checked) | [#116657][i116657] | 2026-12-12 | open |
| Native host disconnects several times a day until the icon is clicked | [#113224][i113224] | 2026-12-01 | open |
| New session silently binds to the wrong browser | [#114060][i114060] | 2026-12-04 | open |
| Concurrent sessions overwrite each other's browser choice | [#115752][i115752] | 2026-12-09 | closed, duplicate |
| Session start replaces the user's active tab with a blank one | [#113211][i113211] | 2026-12-01 | open |
| amazon.com refused by the extension | [#114233][i114233] | 2026-12-05 | open |
| 1Password passkey sign-in fails in Claude's tabs | [#120681][i120681] | 2026-12-26 | open |
| `browser_batch` timeout does not say whether actions ran (platform not checked) | [#120318][i120318] | 2026-12-24 | open |

## 7. Not found, and where looked
- Official SDK or `-p` support statement: [Chrome docs][c], [TypeScript reference][ts] (part unread), docs site search, one web search.
- Full tool list: Chrome docs. Banner: Chrome docs, get started, permissions guide, one web search.
- Covered, minimised, Space behaviour: Chrome docs, get started. Speed measurements or speed reports: issue searches, each read only in part (first 100000 characters).

## Can we use it: partly
Can we use it: partly, because user reports show it works in SDK sessions with `--chrome` on a `/login` paid plan and the host can gate calls with a PreToolUse hook, but Anthropic does not document the SDK route, resumed sessions are reported to lose Chrome on versions around 2.1.345, and nothing promises it works behind other windows without taking focus or the user's tab. Drop it if unobtrusive background work or reliable resume is required; keep it only as an optional, visible-browser tool. Before relying on it, one live test on this Mac should check new and resumed SDK sessions, the hook firing, and a covered window.

[c]: https://code.claude.com/docs/en/chrome
[ts]: https://code.claude.com/docs/en/agent-sdk/typescript
[sp]: https://code.claude.com/docs/en/agent-sdk/permissions
[gs]: https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome
[pg]: https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide
[crow]: https://github.com/corveil/crow/issues/1682
[t3]: https://github.com/pingdotgg/t3code/issues/47495
[bean]: https://github.com/ScenK/Bean/issues/215
[har]: https://github.com/justrach/harness/issues/88
[bb]: https://github.com/get-bb/bb/issues/4707
[fork]: https://github.com/shreyashjagtap157/claude-code/issues/2932
[i39696]: https://github.com/anthropics/claude-code/issues/39696
[i39707]: https://github.com/anthropics/claude-code/issues/39707
[i89148]: https://github.com/anthropics/claude-code/issues/89148
[i97751]: https://github.com/anthropics/claude-code/issues/97751
[i101959]: https://github.com/anthropics/claude-code/issues/101959
[i106407]: https://github.com/anthropics/claude-code/issues/106407
[i106877]: https://github.com/anthropics/claude-code/issues/106877
[i113211]: https://github.com/anthropics/claude-code/issues/113211
[i113224]: https://github.com/anthropics/claude-code/issues/113224
[i114060]: https://github.com/anthropics/claude-code/issues/114060
[i114233]: https://github.com/anthropics/claude-code/issues/114233
[i115752]: https://github.com/anthropics/claude-code/issues/115752
[i116657]: https://github.com/anthropics/claude-code/issues/116657
[i120318]: https://github.com/anthropics/claude-code/issues/120318
[i120681]: https://github.com/anthropics/claude-code/issues/120681
