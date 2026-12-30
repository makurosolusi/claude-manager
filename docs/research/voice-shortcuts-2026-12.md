# Voice shortcuts: what known apps use, and what a web page can catch (T-2494, 30 December 2026)

**What we take from it**

- V is the letter people already know for voice: ChatGPT for Mac uses ⌃⇧V, VS Code dictates with ⌥⌘V. ⌥V / Alt+V alone is used by none of the apps below, and by no browser we read about.
- One key for tap and hold is normal (VS Code, superwhisper); VS Code tells them apart at 500 ms.
- Holding Space is the known push-to-talk (Zoom, Meet, Claude Code), but only outside a text field. Space is no modifier: nobody uses "Space + letter".
- Alt+Shift+B, I, T belong to Edge and Alt+Shift+T, I, A, N to Chrome on Windows; Alt+D, E, F to both. Right Alt is AltGr on many layouts. So: no B for voice replies, and only the left Alt counts.
- A held key can lose its keyup (window blur, Cmd held on a Mac): always let go on blur and on a hidden page, and cap the clip.

Not tested in a browser: whether `preventDefault` beats the browser keys above.

---

**1. Apps** (H = high, M = medium confidence; URLs listed under Sources)

| App, action | Mac / Windows | Tap or hold; changeable | Src, conf |
|---|---|---|---|
| Claude Code, dictate | Space / Space | hold (default) or tap mode; yes | S1 H |
| ChatGPT desktop, voice chat | ⌃⇧V / not listed | not documented; app shortcuts customizable | S2 H |
| ChatGPT dictation; ChatGPT web | not documented | not documented | S2, S3 M |
| Claude Desktop, quick entry dictation | Caps Lock (off until enabled) / Mac only | tap; yes | S4 H |
| Claude Desktop, quick write dictate | Right Cmd / Right Ctrl | hold; yes | S5 H |
| Wispr Flow, push-to-talk; hands-free | Fn; Fn+Space / Caps Lock (or Ctrl+Win); Ctrl+Win+Space | hold, double-tap locks; yes | S6 H |
| superwhisper, toggle | ⌥Space / not documented | toggle, separate push-to-talk (quick tap toggles); yes | S7 H |
| macOS Dictation | Microphone key; other default not named | press; yes | S8 H |
| Windows voice typing | n/a / Win+H | press to start; key change not documented | S9 H |
| VS Code, chat dictation; Voice Mode | ⌘I; ⇧⌘Space / Ctrl+I; Ctrl+Shift+Space | dictation: press or hold; rebindable | S10, S17 H |
| Discord, push-to-talk | default not documented | hold; browser only while focused | S11 M (fetch gave 403; search excerpt) |
| Zoom, temporary unmute | Space / web app Space; Windows desktop not listed | hold; web needs enabling | S12 H |
| Google Meet, push-to-talk | Space / Space | hold; must be enabled | S13 H |

**2. Tap and hold on one key:** VS Code, 500 ms (S14, H). Wispr Flow, 500 ms double-tap window (S6, S15, H). superwhisper, time not documented (S7).

**3. Web page limits** (whether `preventDefault` beats a browser key is not verified)

| Keys | Taken first by | Conf |
|---|---|---|
| Option/Alt+letter | Win Chrome/Edge: Alt+D, E, F. Mac: Option types characters, some are dead keys | S16-S19 H |
| Alt+Shift+letter | Win Chrome: T, I, A, N. Edge: B, I, T. Mac: none listed | S16, S18 H |
| Alt/Option+Space | Windows window menu; superwhisper on Mac if installed | S20, S7 H |
| Ctrl+Space | Mac input-source switch; Windows Chinese IME | S21, S20 H |
| Hold Space | Catchable, but types into a focused field | S1 M |
| Fn | Normally sends no web event | S22 M (excerpt) |
| Cmd/Ctrl+Shift+letter | Many taken: V paste plain (Edge), D bookmark tabs, Edge U read aloud | S16, S18, S23 H |

"Space+B": Space is not a modifier; I found no surveyed app using it.

**Reasons against Option/Alt+V**
Mac Option types characters (S19), so match `e.code` and block the input.
Claude Desktop on Windows uses held Right Alt (S5); Right Alt is AltGr on many layouts (S24).
It is not a familiar voice key: ChatGPT uses ⌃⇧V (S2), VS Code editor dictation ⌥⌘V (S10).

Evidence: pages fetched 30 Dec 2026, except where marked excerpt.

## Details

**4. Hold faults**
- Mac with Cmd held: no `keyup` for other keys. tldraw releases held keys on Meta keyup and on blur, and lets key repeat restore them. Repeat may be disabled (S25, H).
- Claude Code: detects a hold by key repeat, Esc cancels, tap mode stops after 60 s of silence or 10 min (S1).
- Other caps: Wispr 20 min (S6), VS Code 20 min (S10), quick write 2 min (S5).

**5. Settings**
- VS Code: change, remove, reset, search by key, "Show Same Keybindings" for conflicts (S17, H). Automatic conflict warning: not documented.
- Gmail: custom keys off by default, one key per action, `?` shows the list; reset not documented (S26, H).
- GitHub: turn off character keys, pick the palette key from a dropdown; reset not documented (S27, H).
- Zoom: click a shortcut and press the new keys (S12).
- Tooltip key display: not documented in what I read.

**Side finding:** Chrome on Windows lists Alt+Shift+N and Alt+Shift+A (S16). The dashboard already uses both (`src/web/lib/shortcuts.list.ts:65,90`). Not tested.

**Sources**
- S1 https://code.claude.com/docs/en/voice-dictation
- S2 https://learn.chatgpt.com/docs/reference/commands
- S3 https://help.openai.com/en/articles/20001274-chatgpt-voice
- S4 https://support.claude.com/en/articles/12626668-use-quick-entry-with-claude-desktop-on-mac
- S5 https://support.claude.com/en/articles/18981055-use-quick-write-in-claude-desktop
- S6 https://docs.wisprflow.ai/articles/6391241694-use-flow-hands-free
- S7 https://superwhisper.com/docs/get-started/settings-shortcuts
- S8 https://support.apple.com/guide/mac-help/use-dictation-mh40584/mac
- S9 https://support.microsoft.com/en-us/windows/use-voice-typing-to-talk-instead-of-type-on-your-pc-fec94565-c4bd-329d-e59a-af033fa5689f
- S10 https://code.visualstudio.com/docs/configure/accessibility/voice
- S11 https://support.discord.com/hc/en-us/articles/211376518-Voice-Input-Modes-101-Push-to-Talk-Voice-Activated
- S12 https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0067050
- S13 https://support.google.com/a/users/answer/9896256?hl=en&co=GENIE.Platform%3DDesktop
- S14 https://raw.githubusercontent.com/microsoft/vscode/main/src/vs/workbench/contrib/chat/electron-browser/actions/voiceChatActions.ts
- S15 https://docs.wisprflow.ai/articles/4363488655-dictation-starts-but-nothing-is-recorded-cancelled-dictation-and-hold-don-t-tap-notifications-mac-windows
- S16 https://support.google.com/chrome/answer/157179?hl=en&co=GENIE.Platform%3DDesktop
- S17 https://code.visualstudio.com/docs/configure/keybindings
- S18 https://support.microsoft.com/en-us/microsoft-edge/keyboard-shortcuts-in-microsoft-edge-50d3edab-30d9-c7e4-21ce-37fe2713cfad
- S19 https://support.apple.com/guide/mac-help/enter-characters-with-accent-marks-on-mac-mh27474/mac (excerpt)
- S20 https://support.microsoft.com/en-us/windows/keyboard-shortcuts-in-windows-dcc61a57-8ff0-cffe-9796-cb9706c75eec
- S21 https://support.apple.com/en-us/102650
- S22 https://www.w3.org/TR/uievents-code/
- S23 https://support.apple.com/guide/safari/keyboard-and-other-shortcuts-cpsh003/mac
- S24 https://learn.microsoft.com/en-us/answers/questions/2361122/pressing-altgraph-also-presses-ctrl (excerpt, community Q&A)
- S25 https://github.com/tldraw/tldraw/pull/10892
- S26 https://support.google.com/mail/answer/6594?hl=en&co=GENIE.Platform%3DDesktop
- S27 https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-user-account-settings/managing-accessibility-settings