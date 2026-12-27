# Desktop agents for macOS: what is newest (T-2037)

All links opened 2026-12-27. Confidence: **H** = official repo or vendor doc; **M** = project's own claim, not tested, or a developer post; **L** = secondary or indirect.
Page text was read through a fetch tool that converts and sometimes condenses it. Re-open the link before relying on exact wording.
**Overlap not checked:** the three earlier studies (t441, t446, divemakeup) could not be opened by this researcher (web-only tools), so parts below may repeat them.

## Answer first

1. **Base: `cua-driver`** (MIT, Rust). Background input, MCP + CLI, app identity for macOS grants. We add approvals and Stop; its yield-to-human is an unmerged PR.
2. **Second: Peekaboo** (MIT, Swift, macOS 15+). Release 2026-12-23, documented path for launchd use. No takeover detection documented.
3. **Copy the behaviour from: UCU** (MIT, notarized): per-app approval, countdown on risky buttons, Esc x3, waits for the person. 4 weeks old, 24 stars.
4. Claude Code's built-in computer use does not run in `-p` or Agent SDK sessions, so it cannot serve non-interactive agents.
5. Whatever we ship: sign with one stable Developer ID. Ad-hoc signing loses grants on update.

## Claude Code's own

### CLI (source: [CLI doc](https://code.claude.com/docs/en/computer-use), H)

| Question | Exact doc sentence or finding |
|---|---|
| Plain CLI | "Computer use is available as a built-in MCP server called `computer-use`. It's off by default until you enable it." |
| Non-interactive | "Computer use isn't available in non-interactive mode with the `-p` flag." |
| Agent SDK | Doc does not name the SDK. [Issue #106877](https://github.com/anthropics/claude-code/issues/106877) (opened 2026-11-03, open, no maintainer reply seen) reports SDK sessions never get it, and that running `claude --computer-use-mcp` under another name fails on every call (M, user report) |
| Plans | "Computer use is available for Pro, Max, and Ultra plans, and in public beta for Team and Enterprise plans." Also: "Computer use isn't available with third-party providers such as Amazon Bedrock, Google Cloud's Agent Platform, or Microsoft Foundry." |
| macOS | "In the CLI, computer use requires macOS 14 or later and an interactive session." Background: "On macOS 15 or later with Claude Code v2.1.340 or later, you can keep using your Mac while Claude works in the background." |
| Per-app permission | "The first time Claude needs a specific app in a session, a prompt appears in your terminal". Choices: "**Allow for this session** or **Deny**." Browsers and trading platforms are view only, terminals and IDEs click only. |
| One session | "Only one session at a time can use your computer. A session takes a lock at its first computer use action and releases it when the session exits, not when the task finishes." |
| Stop | "To stop Claude, press `Esc` in the terminal. When Claude has full control of your screen, you can also press `Esc` in an approved app. If Claude keeps working, press `Ctrl+C` in the terminal." |
| Watching | "Your terminal window stays visible so you can watch the session. The terminal window is excluded from screenshots." (full control mode). A way for another app to watch: **not confirmed** |

### Desktop app (sources: [Desktop doc](https://code.claude.com/docs/en/desktop.md), [support article](https://support.claude.com/en/articles/14128542), H)

| Question | Exact sentence or finding |
|---|---|
| Plain CLI / `-p` / SDK | Separate product surface: "The Claude Desktop app must be running." Third-party SDK hosts cannot wire it in ([#106877](https://github.com/anthropics/claude-code/issues/106877), M) |
| Plans | "Computer use in the Code tab is available on macOS and Windows for Pro, Max, and Ultra plans. Computer use is in public beta for Team and Enterprise plans." |
| macOS | "On macOS, computer use requires macOS 14 or later." "On macOS 15 or later ... computer use can also run in the background in approved apps while you keep working." |
| Per-app permission | "The first time Claude needs to use an app, a prompt appears in your session. Click **Allow for this session** or **Deny**." A Denied apps list exists. |
| Pointer and typing | "Claude doesn't take over your pointer or keyboard, and it generally waits if you're in the middle of typing." (background mode) |
| Stop | "To stop Claude, press Stop in the chat, task, or session." Esc in full control, Stop in Background mode. |
| One session | **Not confirmed** for Desktop |
| Watching by another app | **Not confirmed** |

### API tool ([tool doc](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool), [SDK toolsets](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk), H)

- Current: `computer_toolset_20260801`, no beta header, 17 member tools (screenshot, zoom, clicks, drag, mouse move/down/up, cursor position, scroll, type, key, hold_key, wait).
- Batching: several `tool_use` blocks per reply; run in order, stop at the first failure, answer the rest with "Not executed: an earlier computer action in this turn failed."
- TypeScript SDK (beta) has `BetaAbstractComputerToolset20260801`: you write the driver. "The SDK doesn't include a browser, a desktop, a ready-made driver". A `confirm` callback is required while type/key/hold_key are on, but it "receives the tool and its input, not the screen".
- [TS guide](https://github.com/anthropics/anthropic-sdk-typescript/blob/main/computer-toolset.md): the `text` field of click, scroll or drag can press keys, so the approver must see those calls too.
- Safety: human confirmation for consequential actions; injection classifiers scan screenshots; the docs advise a dedicated VM or container, which a real owner Mac is not.

## Projects

Stars and "push" dates come from the GitHub API (`https://api.github.com/repos/<owner>/<name>`, opened for each). "Push" is the last push to any branch. Features are each project's own claims; nothing was run.

| Project | Licence, stars, language | Release / push | Targets by | Background (pointer left alone) | Person takes over | Approvals | Call as | Conf. |
|---|---|---|---|---|---|---|---|---|
| [trycua/cua](https://github.com/trycua/cua) ([driver](https://github.com/trycua/cua/tree/main/libs/cua-driver), [README](https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/README.md)) | MIT (driver); 37,190 (whole repo); Rust | push 12-27 | accessibility tree + screenshot | yes, where app supports it | [PR #10490](https://github.com/trycua/cua/pull/10490): yield + double Esc, **open, merge conflict, off by default**. [PR #10044](https://github.com/trycua/cua/pull/10044) (merged 12-22) tags driver events | no dialog of its own; `standard` mode is promptless, `bounded` limits tools | MCP stdio, CLI, TS SDK | H/M |
| [Peekaboo](https://github.com/openclaw/Peekaboo) | MIT; 5,683; Swift | v4.11.1, 12-23 | accessibility + screenshots | yes for targeted input; foreground needs `--allow-foreground` | not documented ([permissions doc](https://raw.githubusercontent.com/openclaw/Peekaboo/main/docs/permissions.md)) | consent for foreground actions only | CLI, MCP (stdio; HTTP localhost + token) | H/M |
| [agent-desktop](https://github.com/lahfir/agent-desktop) | Apache-2.0; 29,635; Rust | v1.4.1, 12-09 | accessibility tree, no pixel matching | yes by default; `--headed` uses real input | not mentioned | none described | CLI (JSON), MCP, C library | M |
| [UCU](https://github.com/aha-duoduoduo/UCU) (features read on a [fork](https://github.com/MichaelC001/UCU)) | MIT; 24; Go + Obj-C | push 12-22; created 11-29 | accessibility, screenshots + OCR fallback | yes; agent cursor shown | foreground actions wait until typing and mouse stop; Esc x3 pauses all | per app/site, 2 s cancel countdown on risky buttons, payment pages ask | MCP stdio; notarized app | M |
| [DeskDive](https://github.com/lymvista/DeskDive) | Apache-2.0 (MIT OR Apache per claude-dive); 6,598; Rust | v0.5.2, 12-26; created 12-15 | screen capture + Vision OCR; tree use not stated on its page | **not confirmed** | physical mouse/key pauses and releases held keys | local Confirm dialog that MCP tools cannot click; modes incl. Unattended | MCP (`deskdive mcp`) | M |
| [claude-dive](https://github.com/charlesdove977/claude-dive) ([README](https://raw.githubusercontent.com/charlesdove977/claude-dive/main/README.md)) | MIT or Apache-2.0; 6; JavaScript | push 12-18; no release | DeskDive; names via accessibility, else screenshots | no background claim | mouse or key pauses; Esc x2 stops; voice "stop" | Confirm (click, Return, spoken yes), cancels after about 10 s; anyone nearby can say yes | **no MCP server**; an app, not a part | M |
| [thirdhand](https://github.com/2witstudios/thirdhand) | MIT; 0; Rust (+ Swift sources) | push 12-27; created 12-25 | accessibility only, no window pictures | yes | waits for a typing pause; ctrl+option+Esc | send/delete/buy/publish ask; no answer in 1 min = no | MCP stdio to signed app | M |
| [deskhand](https://github.com/all3n2601/deskhand-mcp) | Apache-2.0; 2; Rust | push 12-27; v0.0.1 unreleased | accessibility tree | yes; pointer actions refused by default | Esc x2; `user_active` check, method not described | policy "ask", prompt or Touch ID; refused if nobody | MCP stdio (60 tools) | M |
| [macinto-sh](https://github.com/dorkitude/macinto-sh) | MIT; 9; Swift app + Rust CLI | push 12-25; created 10-15 | accessibility tree + capture | **not confirmed** | none described | person must enable by mouse; auto-off after 30 min default | CLI, MCP; notarized | M |
| [computer-use-mcp](https://github.com/apohl79/computer-use-mcp) (fork of [minghinmatthewlam's](https://api.github.com/repos/minghinmatthewlam/computer-use-mcp), 52 stars, push 08-17) | MIT; 0; Swift | push 11-22 | accessibility first, pixel fallback | yes by default | yields if real input in the last 1 s on the target app | destructive labels, password fields, listed apps need `confirm: true`, which the calling agent itself can send | MCP stdio | M |

Also noted on [cua's README](https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/README.md): the optional screen-parsing extension is not MIT (its icon detector is AGPL-3.0). Do not include it.

## macOS permissions

| Question | Finding | Conf. |
|---|---|---|
| Ad-hoc binary updated | Apple [TN3127](https://developer.apple.com/tutorials/data/documentation/technotes/tn3127-inside-code-signing-requirements.json): "Ad hoc signed code ... has a DR but it's tied to that specific version of the code." [Apple DTS](https://developer.apple.com/forums/thread/678819): with unsigned or ad-hoc code "the system can't tell that version N+1 of your code is the same as version N, and thus you'll encounter excessive prompts." So expect a re-grant after every update | H |
| Developer ID | TN3127: macOS records the app's designated requirement and checks each new version against it. [Apple DTS](https://developer.apple.com/forums/thread/730043) advises a stable identity (Developer ID for distribution). Changing team breaks it: [Peekaboo 3.9.6](https://raw.githubusercontent.com/openclaw/Peekaboo/main/docs/permissions.md) moved teams and users had to re-grant | H |
| Who gets the grant under launchd | TCC uses the "responsible code/process" ([Apple DTS](https://developer.apple.com/forums/thread/678819), [Qt blog](https://www.qt.io/blog/the-curious-case-of-the-responsible-process)). If a launchd agent is not attributed to its app, Apple says add `AssociatedBundleIdentifiers` to the plist. Measured case ([orca #73061](https://github.com/stablyai/orca/issues/73061), macOS 27.3): the plist started a bash script, so the grant went to Homebrew bash and was lost on `brew upgrade`. Design inference: launchd should start the signed binary directly, never through a shell or script runner. Check with `sudo launchctl procinfo <pid>`. An Apple statement for a bare binary with no bundle: **not confirmed** | M |
| Screen capture from launchd | [Peekaboo](https://raw.githubusercontent.com/openclaw/Peekaboo/main/docs/permissions.md): in LaunchAgent sessions use its bridge host, else capture may return only wallpaper or a redacted image | M |
| Monthly Screen Recording prompt on 15 | Yes, monthly since Sequoia beta 6 ([Tsai](https://mjtsai.com/blog/2024/08/08/sequoia-screen-recording-prompts-and-the-persistent-content-capture-entitlement/), [Der Flounder](https://derflounder.wordpress.com/2024/10/31/managing-user-notifications-for-apps-which-request-screen-access-on-macos-sequoia-15-1/)); 15.1 notes say fewer prompts for apps used regularly | M |
| What avoids it | (a) MDM key `forceBypassScreenCaptureAlert`, managed Macs, 15.1+; one reader says it stopped working on 15.2. (b) Entitlement [persistent-content-capture](https://developer.apple.com/tutorials/data/documentation/bundleresources/entitlements/com.apple.developer.persistent-content-capture.json): for VNC apps, needs Apple's approval. (c) Editing `ScreenCaptureApprovals.plist` (third-party trick, needs Full Disk Access; not advised). (d) System picker `SCContentSharingPicker`: the person picks each time, unfit for unattended use. No clean option for an unmanaged personal Mac was found | M |

## Not confirmed

| Item | What was tried |
|---|---|
| Another app watching Claude Code's computer use | CLI doc, Desktop doc (first 100,000 characters; the rest not readable), support article. So our dashboard should plan its own screen capture |
| Desktop app one-session lock | Same pages |
| Overlap with the three earlier studies | No tool to read local files; `file://` fetch rejected |
| Monthly prompt behaviour on 15.6 exactly; whether a regularly used app is never re-asked | Web search and two posts from 2024 |
| Grant survival across a Developer ID update, tested by someone on 15.6 | Web search; only Apple's general rule and anecdotes |
| Memory use of any driver on an 8 GB Mac | Project pages give no figure |
| Private macOS APIs in cua-driver (risk on OS updates) | README and PR #10044 do not say. computer-use-mcp offers an opt-in SkyLight input step |
| DeskDive background input; how it reads the screen | Its repo page. DeskDive builds are "Unsigned and not notarized yet", so grants are likely lost on update |
| Which partner drivers Anthropic lists for the SDK computer toolset, and any for a local Mac | Doc section not reached; a search named browser and sandbox vendors only |
| macOS 27 effect | CLI doc says Accessibility moved in System Settings on 27.x. Relevant only if the Mac is upgraded from 15.6 |

## Sources

Every link in the text above was opened, plus the GitHub API pages for: trycua/cua, openclaw/Peekaboo, lahfir/agent-desktop, aha-duoduoduo/UCU, lymvista/DeskDive, charlesdove977/claude-dive, 2witstudios/thirdhand, all3n2601/deskhand-mcp, dorkitude/macinto-sh, apohl79/computer-use-mcp (`https://api.github.com/repos/<owner>/<name>`), and `releases/latest` for Peekaboo, agent-desktop and DeskDive.
