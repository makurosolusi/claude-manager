# Can a third-party local app use Claude Code `/voice`? (T-2018)

All links read on 2026-12-27. Confidence: high = official or primary page read; medium = project's own page, or partial read; low = blog, press summary or search snippet only ("unofficial").

## Short answer

- No documented interface was found for `/voice` outside the interactive CLI and the VS Code extension.
- Two working routes exist in other people's projects: drive the official CLI in a terminal, or call the private voice endpoint with the login token. The second conflicts with the legal page (my reading).
- The terminal route has no explicit permission or ban for dictation in what was read.

## 1. Documented interface outside the interactive CLI: not found (confidence medium)

| Fact | Source | Confidence |
|---|---|---|
| Feature request to expose dictation over stream-json / Agent SDK, opened Dec 25, 2026. Open, labelled Backlog, no staff comment seen | [#120464](https://github.com/anthropics/claude-code/issues/120464) | high |
| Same request, Nov 9, 2026. Closed "not planned" on Dec 13, 2026 by the stale bot for inactivity; no staff comment. This is not a staff decision | [#108577](https://github.com/anthropics/claude-code/issues/108577) | high |
| Docs search for voice + SDK, hook, headless returned only the CLI dictation page, keybindings, agent view and desktop voice calls | [docs search](https://code.claude.com/docs/.well-known/search?q=voice%20dictation%20Agent%20SDK%20speech%20to%20text) | medium |
| Dictation also works in agent view (hold mode). This is still the interactive CLI | [agent view](https://code.claude.com/docs/en/agent-view#peek-and-reply) | high |
| Claude Code CHANGELOG 2.1.347 to 2.1.358: one dictation line (2.1.353, VS Code sign-in fix), nothing about SDK or headless | [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) | medium (older entries not read) |
| Agent SDK changelogs: no voice, speech or audio line. Python up to 0.2.194; TypeScript 0.3.358 down to about 0.3.178 | [Python](https://github.com/anthropics/claude-agent-sdk-python/blob/main/CHANGELOG.md), [TypeScript](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md) | medium |
| Public Anthropic speech-to-text API: not found in the platform docs index (parts read) or a search of Anthropic sites | [index](https://platform.claude.com/llms.txt), [product post, Dec 17, 2026](https://claude.com/resources/articles/talk-instead-of-type) | medium |

Searches used: docs index llms.txt; two docs searches (above, and "VOICE_STREAM voice hook control request headless"); web searches "voice dictation Agent SDK headless stream-json remote support 2026", "Anthropic speech-to-text API public 2026", "anthropic.com news 2026 voice speech-to-text announcement API"; the three changelogs.

## 2. Open-source projects (stars and last push from the GitHub API)

"Works?" comes from each project's own pages. None was run or tested here.

| Project | Stars / last push | Method | Works? | Conf. |
|---|---|---|---|---|
| [agent-huddle](https://github.com/Djangss/agent-huddle/issues/218) | 4 / 2026-12-23 | Official CLI hidden in tmux, `/voice` tap mode, reads the screen; a `UserPromptSubmit` hook blocks the prompt so no model turn runs | Desktop reported working on CLI 2.1.357 (first words about 1.2 s); one unexplained session exit, one restart bug fix unverified; phone part planned, not shown working | medium |
| [voice_record](https://github.com/Yarodash/voice_record) | 0 / 2026-11-17 | Official CLI in a hidden pseudo-terminal, held Space, audio fed to a virtual microphone (Steam driver), Windows only | Unverified, no test results | medium |
| [chimaera PR #214](https://github.com/martinappberg/chimaera/pull/214) | 13 / 2026-12-19 | Browser mic button, private voice endpoint with the login token | Merged (2026-09-29 per page); PR itself warns endpoint is undocumented and may be refused | medium |
| [claude-code-voice](https://github.com/eladcandroid/claude-code-voice) | 7 / 2026-03-30 | Redirects the CLI's own voice connection through an undocumented variable to a local server; proxies to the private endpoint with the token | Not stated | medium |
| [anthropic-stt](https://github.com/jaskier-os/anthropic-stt) | 2 / 2026-11-12 | HTTP bridge to the private endpoint with the login token | Not stated | medium |
| [claude-stt (aeroxy)](https://github.com/aeroxy/claude-stt) | 0 / 2026-12-26 | System-wide macOS dictation through a separate proxy that holds the Claude login (private endpoint) | Not checked (4 open issues, not read) | low |
| [hermes plugin](https://github.com/jaeyeopme/hermes-plugin-claude-subscription-voice) | 0 / 2026-12-15 | Private endpoint with the local login | Not checked | low |
| [type4voices](https://github.com/jaxontan/type4voices) | unknown | Private endpoint with the token; author warns it does what the legal page prohibits (search snippet) | Page returned 404 on 2026-12-27 | low |

None of these was seen marked archived. The list is not exhaustive.

## 3. Terms today

### Legal and compliance page (undated, read 2026-12-27; confidence high)
[Link](https://code.claude.com/docs/en/legal-and-compliance)
- "**OAuth authentication** is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications."
- "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow."
- "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code as described under *Can customers offer Claude Code in their products?* above."
- "Unless we've mutually agreed otherwise, preinstalling or running Claude Code in your products or services (e.g. in hosted sandboxes or other agent infrastructure) requires agreeing to our Commercial Terms of Service and complying with the conditions below" (binary unmodified; each user signs in with own credential; no reselling).
- "Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice."

### Consumer terms (effective Oct 8, 2025, so pre-2026; confidence high)
[Link](https://www.anthropic.com/legal/consumer-terms). Section 3 forbids: "Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise."

### Usage policy (effective Dec 8, 2026; confidence medium)
[Link](https://www.anthropic.com/legal/aup): "Intentionally bypass or interfere with capabilities, restrictions, or guardrails established within our products". No sentence about third-party front ends was found.

### Agent SDK and headless (confidence high)
- [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview#get-started): "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."
- [Help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), update of June 15, 2026: "For now, nothing has changed: Claude Agent SDK, `claude -p`, and third-party app usage still draw from your subscription limits."

### What this means (my reading, not Anthropic's statement; confidence medium)
- Taking the login token and calling the voice endpoint: conflicts with "may not collect, store, or intermediate Claude.ai credentials or session tokens".
- Running the unmodified CLI that the user signed in: the legal page allows the end user's sign-in. Whether an open-source local dashboard counts as "your products or services" needing Commercial Terms is not answered.
- Driving `/voice` by simulated key presses: not named anywhere read. Unclear whether it is "ordinary use" or "automated" access.

### Enforcement in 2026
- April 4, 2026: subscription limits stopped covering third-party harnesses, starting with OpenClaw ([TechCrunch](https://techcrunch.com/2026/04/04/anthropic-says-claude-code-subscribers-will-need-to-pay-extra-for-openclaw-support/), press, confidence medium). The later June 15 help-center text says third-party app usage draws from subscription limits again or still, so do not treat April as the current state.
- January to March 2026 blocking of tools such as OpenCode: unofficial, [blog](https://falcao.org/posts/anthropic-claude-access-crackdown-ecosystem-fallout/), confidence low.
- Blocking of any voice project: not found (searches: "Anthropic blocks third-party apps subscription OAuth 2026 enforcement ...", and the voice project searches). This does not show that none happened.

## 4. Voice input in other front ends

| Front end | Voice input | Source | Conf. |
|---|---|---|---|
| Happy | Own voice agent: ElevenLabs on mobile; OpenAI GPT-Live for experimental desktop calls | [docs](https://happy.engineering/docs/features/voice-coding-with-claude-code/) | high |
| CloudCLI (claudecodeui) | OpenAI-style speech API, default `whisper-1` (retires 2027-02-26 per the issue), override `VOICE_STT_MODEL` | [#1951, Dec 2026](https://github.com/siteboon/claudecodeui/issues/1951) | medium |
| Conductor | Apple on-device dictation only, macOS 26 (v0.107.1, Dec 2026). Seen only in a search summary; a direct read of the changelog showed titles only | [changelog](https://www.conductor.build/changelog) | low |
| opcode (Claudia) | Not found: README mentions no voice or microphone | [repo](https://github.com/winfunc/opcode) | medium |
| Vibe Kanban | Built-in voice not found; a user reports SuperWhisper cannot type into the chat (Feb 2026). Project is sunsetting (unofficial, search summary) | [#2497](https://github.com/BloopAI/vibe-kanban/issues/2497) | low |
| Claude desktop, Code tab | Voice calls, public beta (documented). Mic button and Cmd+D dictation reported in user issues; engine not stated | [docs](https://code.claude.com/docs/en/desktop#talk-to-claude-in-a-voice-call), [#112213](https://github.com/anthropics/claude-code/issues/112213) (snippet) | calls high, dictation low |

Searches for opcode, Conductor and Vibe Kanban voice: "Conductor app voice dictation changelog 2026; Vibe Kanban voice input; opcode Claudia voice dictation", "winfunc opcode voice dictation issue microphone", "BloopAI vibe-kanban voice input speech to text".

## Still unknown

- Whether Anthropic permits a host app to drive `/voice`; #120464 asks exactly this, unanswered. Contact: [sales](https://www.anthropic.com/contact-sales).
- Whether the Commercial Terms condition applies to claude-manager.
- Whether driving `/voice` in a terminal works with a phone microphone on macOS. The CLI records from the Mac's microphone, so phone audio would need a virtual input device; no tested macOS project was found.
