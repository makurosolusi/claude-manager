# Keeping a Mac unlocked after Screen Sharing disconnects

Researched 2026-12-29 (all links accessed that day). Web only: nothing was run or changed. Target: iMac M1, macOS 15.6.1.
Marks: **documented by Apple**, **reported by users** (any non-Apple source, vendor docs included), **not found**. S-numbers point to the source list.
Confidence: medium for the setting (one dated live test on 15.7.4), low for everything about High Performance mode.

## Short answer

- `RestoreMachineState = NO` is the setting found for this, tested on macOS 15.7.4. **reported by users** [S2](https://raw.githubusercontent.com/omaribrahim6/t3nokvm/master/docs/PROMPT_MATRIX.md)
- A test on 15.6.1 or with Apple's Screen Sharing app: **not found**.
- Apple documentation for the setting or for the lock on disconnect: **not found** (in the Apple pages opened and searches made).

## Case 1: a setting that works on macOS 15

- Command: `sudo defaults write /Library/Preferences/com.apple.RemoteManagement RestoreMachineState -bool NO`. **reported by users** [S1](https://github.com/omaribrahim6/t3nokvm/pull/14.diff)
- On macOS 15.7.4 (live test, 2026-12-22), after it was set, a disconnect left the screen unlocked. **reported by users** [S2](https://raw.githubusercontent.com/omaribrahim6/t3nokvm/master/docs/PROMPT_MATRIX.md)
- Limit of that test: the client was the project's own VNC-protocol (RFB) client with Apple authentication, not Apple's app. **reported by users** [S2](https://raw.githubusercontent.com/omaribrahim6/t3nokvm/master/docs/PROMPT_MATRIX.md)
- Who runs it: an administrator. **reported by users** [S1](https://github.com/omaribrahim6/t3nokvm/pull/14.diff)
- Restart: no Screen Sharing restart was needed. **reported by users** [S2](https://raw.githubusercontent.com/omaribrahim6/t3nokvm/master/docs/PROMPT_MATRIX.md)
- It applies from a fresh unlock session; no Mac restart or new login is mentioned (source speaks of macOS 26+). **reported by users** [S3](https://github.com/edmund-io/iphone-duo-macbook-mini)
- Before changing, record the old value: `defaults read /Library/Preferences/com.apple.RemoteManagement RestoreMachineState`. **reported by users** [S3](https://github.com/edmund-io/iphone-duo-macbook-mini)
- Undo if the key did not exist: `sudo defaults delete /Library/Preferences/com.apple.RemoteManagement RestoreMachineState`; otherwise write the old value back (26+ source). **reported by users** [S3](https://github.com/edmund-io/iphone-duo-macbook-mini)
- It is Mac-wide and affects every Screen Sharing client; manual and idle locking still apply. **reported by users** [S3](https://github.com/edmund-io/iphone-duo-macbook-mini)

## Case 2: settings that only worked on older versions

- A version where `RestoreMachineState` stopped working: **not found**.
- Old posts cite it for Sierra. **reported by users** [S4](https://qastack.com.de/apple/217908/how-to-stop-display-from-turning-off-when-i-disconnect-a-screen-sharing-client)
- A different trick, `defaults write com.apple.screensaver askForPassword 0`, stopped working "around macOS 13". It concerns the idle lock, not disconnect. **reported by users** [S5](https://devthrottle.com/docs/reference/mac-unattended)

## Case 3: is the earlier state put back?

- With the key unset, the Mac locks again when the last viewer that found it locked disconnects, even if a second viewer joined later (15.7.4). **reported by users** [S2](https://raw.githubusercontent.com/omaribrahim6/t3nokvm/master/docs/PROMPT_MATRIX.md)
- Older wording of the same: it re-locks if it was locked at the first connection (no version). **reported by users** [S4](https://qastack.com.de/apple/217908/how-to-stop-display-from-turning-off-when-i-disconnect-a-screen-sharing-client)
- A test showing that unlocking at the iMac before connecting keeps it unlocked: **not found**. It is only an inference from "found it locked" above.
- High Performance mode blanks the Mac's physical displays when you sign in as the logged-in user (Sonoma 14+). **documented by Apple** [S6](https://support.apple.com/guide/remote-desktop/use-high-performance-screen-sharing-apdf8e09f5a9/mac)
- Whether High Performance or a virtual display changes the lock on disconnect: **not found**.

## Case 4: where sources disagree

- Conditional: the lock follows only a viewer that found the Mac locked. **reported by users** [S2](https://raw.githubusercontent.com/omaribrahim6/t3nokvm/master/docs/PROMPT_MATRIX.md)
- Unconditional wording: `ScreensharingAgent` calls `SACLockScreenImmediate` when the last viewer leaves (no version). **reported by users** [S7](https://github.com/misswell/AgentSpace/releases/tag/v0.1.74)
- Not settled here. The iMac log shows the lock at disconnect, but it is not stated whether the iMac was locked when that session began.
- A related report has `ScreensharingAgent` locking 72 ms after an unlock, cause unconfirmed (no version). **reported by users** [S8](https://github.com/dlev02/Casement/issues/121)

## VNC and Remote Management

- Screen Sharing and Remote Management cannot both be on. **documented by Apple** [S9](https://support.apple.com/guide/mac-help/turn-screen-sharing-on-or-off-mh11848/mac)
- Remote Management also has a VNC password option. **documented by Apple** [S13](https://support.apple.com/guide/remote-desktop/virtual-network-computing-access-and-control-apde0dd523e/mac)
- With Screen Sharing, Escape on the controlled Mac ends a High Performance session; with Remote Management it does not. **documented by Apple** [S10](https://support.apple.com/guide/mac-help/screen-sharing-type-options-on-mac-mchl1883115d/mac)
- A different lock-on-disconnect behaviour for Remote Management or for VNC-password viewers: **not found**.
- A note updated in 2026 uses the same key for VNC disconnects (no version). **reported by users** [S11](https://notes.billmill.org/computer_usage/mac_os/stop_mac_os_from_locking_the_screen_when_vnc_disconnects.html)

## Security price of each way

- `RestoreMachineState = NO`: the desktop can stay open at the iMac after you leave; with display sleep and screen saver off, nothing would lock it. **not found** as a stated warning (inference).
- VNC password: non-Apple viewers expect it stored in a cryptographically unsecured form. **documented by Apple** [S12](https://support.apple.com/guide/remote-desktop/set-up-a-computer-running-vnc-software-apdbed09830/mac)
- Third-party VNC viewers might not encrypt keystrokes, and VNC control gives nearly unrestricted access. **documented by Apple** [S13](https://support.apple.com/guide/remote-desktop/virtual-network-computing-access-and-control-apde0dd523e/mac)
- Automatic login is unavailable while FileVault is on. **documented by Apple** [S14](https://support.apple.com/en-us/102316)
- Without FileVault, an Apple silicon Mac is still encrypted but lacks the extra login-password protection. **documented by Apple** [S15](https://support.apple.com/guide/mac-help/protect-data-on-your-mac-with-filevault-mh11785/mac)
- Automatic login stores the password obfuscated, not encrypted, in `/etc/kcpassword`. **reported by users** [S16](https://derflounder.wordpress.com/2023/03/04/setting-a-user-account-to-automatically-log-in-using-sysadminctl-on-macos-ventura/)
- "Require password after screen saver begins or display is turned off" controls the idle lock; relaxing it leaves an idle Mac open. **documented by Apple** [S17](https://support.apple.com/guide/mac-help/change-lock-screen-settings-on-mac-mh11784/mac)

## What others advise for a Mac used by agents

- Anka: enable automatic login for the current user on build nodes. **reported by users** [S18](https://docs.veertu.com/anka/anka-build-cloud/getting-started/preparing-and-joining-your-nodes/)
- Orka (TeamCity plugin): GUI work needs automatic login plus a LaunchAgent. **reported by users** [S19](https://github.com/macstadium/orka-teamcity-plugin)
- DevThrottle: never let the screen lock, turn the display off instead; automatic login, FileVault off. **reported by users** [S5](https://devthrottle.com/docs/reference/mac-unattended)
- Agentastic: either turn the lock screen off (on a Mac in a place you control) or let it unlock through Screen Sharing. **reported by users** [S20](https://www.agentastic.dev/docs/guides/remote-mac-computer-use)
- macrun (macOS 26, 27): automatic login, FileVault off, private network only, clear `autoLoginUserScreenLocked`. **reported by users** [S21](https://macrun.dev/blog/auto-login-on-a-headless-mac)
- OpenAI Codex keeps the lock and unlocks briefly during its own turns through an authorization plug-in; it relocks on local input. **reported by users** [S22](https://learn.chatgpt.com/docs/computer-use)
- cua: run it in the desktop session the agent drives (macOS 14+). **reported by users** [S23](https://cua.ai/docs/cua-driver/quickstart)
- Advice on locked screens in cua's quickstart [S23] or Peekaboo's README [S24](https://github.com/openclaw/Peekaboo): **not found**.
- A firm recommendation for a separate user account for agents: **not found**.

## Recommendation

Set `RestoreMachineState` to NO once (administrator; undo as above), then connect from the laptop, disconnect, and check that the log shows no `SACLockScreenImmediate`. Use it only if an open desktop at the iMac is acceptable; automatic login does not address this lock and would cost FileVault.

## Sources (date; macOS version spoken of)

- S1, S2: t3nokvm PR 14 and test matrix; 2026-12-19 to 22; 15.7.4. S3: edmund-io README; undated, 2026 footer; 26+.
- S4: qastack mirror of Apple Stack Exchange; undated, one comment July 2018; Sierra to Catalina beta. S5: DevThrottle; 2026; 13.
- S6, S10: Apple guides; undated; 14+ (selector up to 27). S9, S15, S17: Apple Mac Help; undated; selector up to 27.
- S12, S13: Apple Remote Desktop guide; undated; 13.6 in related links. S14: Apple 102316; 2026-05-19; 13+.
- S7: AgentSpace; 09 Oct, year not shown; none. S8: Casement issue; 2026-12-28; none. S11: llimllib note; updated 2026-10-18; none.
- S16: Der Flounder; 2023-03-04; 13. S18: Veertu; undated; none. S19: Orka plugin; undated; none. S20: Agentastic; 2026-11-08; none.
- S21: macrun; 2026-09-24; 26, 27. S22: OpenAI; undated; none. S23: cua; undated; 14+. S24: Peekaboo; undated; 15+.
- Could not be read: Jamf Nation and MacRumors threads (HTTP 403), Apple Community (redirect), Apple Stack Exchange (refused), michaelkupietz.com (title only). MacAdmins: nothing found.
