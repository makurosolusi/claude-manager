# Mouse & keyboard: build contract, stages 1 and 2 (T-2081)

Written by the architect, decided by the manager on 2026-12-28 after the owner said yes to building. It settles what `desktop-control-t2037.md` left open; where the two differ, this one counts.

**Decided**
1. The owner's Yes on the Mac is a click on a small card the helper draws, not on the web page. Clicking the page would bring the browser to the front, and a page on this Mac looks the same as an agent's HTTP call.
2. The live picture of the whole screen goes only to a paired device elsewhere: any process on this Mac can get the page token. On this Mac the page shows **the last window picture the agent got** instead (section 5), so it is never empty and gives nothing an agent does not have already.
3. Turning off also removes both macOS permissions, so an agent that edits the config or calls `enable` gains nothing. For every day there is Stop, which keeps them.
4. The owner always types passwords himself. Saved secrets are left out.

## 1. Helper binary
- **Choice:** commit a universal binary, because Linux cannot compile Swift and the Mac job stays off.
- **Files:** `native/desktop/bin/{helper,Info.plist,AppIcon.icns,version,binary.sha256}`.
- **Version:** `version` is the first 12 hex digits of the SHA-256 over sorted `native/desktop/*.swift` plus the build flags.
- **Rebuild:** `bun run build:desktop` (Mac only). It uses swiftc for arm64 and x86_64 at macOS 14.0, then `lipo`, then the icon steps of `scripts/build.native.ts:145`.
- **Minimum macOS 14:** `SCScreenshotManager` [does not exist on 13](https://github.com/simular-ai/simulang-js/issues/38). macOS 13 shows "Needs macOS 14 or newer."
- **Embedding:** `scripts/build.ts:84` adds the folder `desktop-helper` for darwin targets only. It is read as in `src/server/vad.assets.ts:43`; from source, from `native/desktop/bin`.
- **Size:** not measured. The test fails above 2 MB in total.

## 2. Lifecycle (`src/desktop/desktop.install.ts`)
- **App:** `~/Applications/claude-manager/claude-manager.app`. The subfolder avoids a clash with an installed web app.
- **Bundle id:** `com.makuro.claude-manager.desktop`. `CFBundleName` is `claude-manager`, `LSUIElement` is true.
- **Signing:** new `signBundle(app, identifier)` in `sign.local.ts`. It uses `localIdentity`, `sign.lock` and `signViaAgent` with new `runtime?: true` (`--options runtime`). It throws on failure and never falls back to ad hoc as `signLocal:217` does.
- **LaunchAgent** `dev.claude-manager.desktop`, with its own plist renderer:
  - no RunAtLoad or KeepAlive; `ThrottleInterval` 1
  - `Sockets.main` = `{SockPathName: ~/.claude-manager/desktop/helper.sock, SockPathMode: 384}`
  - The helper takes the socket with [`launch_activate_socket`](https://keith.github.io/xcode-man-pages/launch.3.html), so connecting starts it.
- **Idle:** the dashboard disconnects after 2 minutes with no lock, viewer or open setup. The helper exits 10 s after losing its connection.
- **Enable:** check platform and service → `tccutil reset` Accessibility and ScreenCapture for the bundle id → write app → sign → bootstrap → `enabled: true`. Any failure undoes all of it.
- **Disable:** stop → bootout → reset both → delete app and plist → `enabled: false`. If a reset fails, the feature stays off and the page shows [Try again].
- **Version differs at `hello`:** replace and re-sign once no agent holds the lock. The identity is the same, so permissions stay.
- **Uninstall:** `uninstall.command.ts:49` calls `removeDesktop()` first.

## 3. Wire protocol
Unix socket. Each frame is a 4-byte big-endian length plus UTF-8 JSON, 8 MB at most. One connection at a time.

**Helper checks the dashboard**, all required:
1. Audit token (`LOCAL_PEERTOKEN`) → `SecCode`: identifier `com.makuro.claude-manager`, same leaf certificate as its own.
2. The peer's pid equals `SMJobCopyDictionary(kSMDomainUserLaunchd, "dev.claude-manager.dashboard")["PID"]`. This stops the `BUN_BE_BUN` one-liner. The call is deprecated but [reported working on macOS 26](https://github.com/phoenixjyb/reasonFirst/pull/102).

If check 2 returns nothing on the real Mac, stop and return to the architect. Do not weaken it.

**Dashboard checks the helper:** see section 11, rule 1. (The first version checked nothing here. That was wrong: a false helper's "yes" would have counted at the real one after the socket was put back.)

Request `{id,m,…}`; reply `{id,ok:true,…}` or `{id,ok:false,code:Reason,message,typed?}`. `id` is only ever the request's number; the owner's question has its own id in the field `ask`.

| m | Fields | Reply | Timeout |
|---|---|---|---|
| hello | – | version, grants, stopped | 3 s |
| grants | – | ax, screen | 3 s |
| ask-grant | which | – | 3 s |
| see | image: boolean | snap | 5 s |
| probe | act | probe | 2 s |
| act | act, expect (probe.hash) | typed? | 9 s |
| frame | behind?: {pid, windowId} (section 16) | data (JPEG base64), w, h | 3 s |
| card | ask, kind: "ask"\|"allow", title (finished sentence), lang: "en"\|"id", agent, app, name, crop?, until | – | 2 s |
| card-close | ask | – | 2 s |
| stop / resume / quit | – | – | 1 s |

Events: `{ev:"owner"}` (at most one per 250 ms), `{ev:"stop"}` (Esc), `{ev:"screen",locked}`, `{ev:"grants",ax,screen}`, `{ev:"card",ask,yes}`. The buttons: "Yes, this once" / "No" ("Ya, sekali ini" / "Tidak"); a card of kind "allow", whose Yes lasts, says "Yes" ("Ya").

- **Dashboard dies:** the helper releases buttons, stops typing, closes the card, exits.
- **Helper dies:** pending calls fail as `helper` and the dashboard reconnects at once. The new helper reads `held.json`, written before each press, and releases first.
- **A timeout** is a refusal and is never retried.

## 4. Permissions
- **Truth:** `ax` = `AXIsProcessTrusted()` and a real read of the front app. `screen` = `SCShareableContent` answers and one capture succeeds.
- **During setup:** ask every second. While `screen` is false, restart the helper every 3 s, because macOS may keep the old answer per process.
- **Dead switch:** 20 s after [Open settings] and still false → `hint:"dead"` and [Put it right]. That runs `tccutil reset`, restarts the helper and asks macOS again. The owner flips that switch once more.
- **Old row:** the dashboard reads `AXIsProcessTrusted()` of itself through `bun:ffi`, read only, failure = unknown. True → `hint:"old-row"`: turn on the row with our icon, turn off the other. We cannot remove a path-based row.

## 5. Live picture
- **Capture:** `SCScreenshotManager.captureImage` of the display with the front window, scaled by the configuration to 1440 px wide at most. JPEG quality 0.55, cursor shown. One capture at a time, nothing queued.
- **Rate:** 5 fps at most; the page asks for `maxFps: 2` on a narrow screen.
- **Memory:** 150 MB peak. Above that, the helper exits and restarts.
- **Stream:** reuse the hub socket with `DESKTOP_ID = "b-desktop-1"`, which passes `ID_RE` (`browser.registry.ts:37`). Branches needed:
  - `openUpstream` (`browser.frames.ts:125`)
  - `opening` (`browser.upstream.ts:79`)
  - `join` (`browser.broker.ts:128`)
- **Input** stays refused: `gate` finds no session file (`browser.broker.ts:169`).
- **Who may watch:** `ws.data.elsewhere === true`, set in `managers.ws.ts:121` from `ownerElsewhere(req)`.
- **Black areas:** frames of secure fields, scanned every second, plus the focused field while secure input is on. Read before and after capture; both are painted.
- **Agent picture:** front window only, 1280 px at most, from `see`.
- **Last seen:** the broker always asks the helper for the picture (and leaves it out of the reply when the agent said `--no-image`), keeps only the newest one in memory and serves it as `GET /api/desktop/seen`. Dropped on Stop, on turning off, and 2 minutes after the lock is free. Never written to disk by the broker.

## 6. Types, routes, config, command

`src/desktop/desktop.types.ts` (final):
```ts
export const DESKTOP_ID = "b-desktop-1";
export const ASK_MS = 600_000, YES_MS = 120_000, QUIET_MS = 5_000, IDLE_MS = 120_000, TEXT_MAX = 2_000, NODES_MAX = 64;
export type Which = "ax" | "screen";
export type Grants = Record<Which, boolean>;
export type Rect = { x: number; y: number; w: number; h: number }; // global points
export type Display = Rect & { id: number; pxW: number; pxH: number };
export interface Node { ref: number; role: string; name: string; frame: Rect; secure: boolean }
export interface Snap { id: string; app: string; bundleId: string; windowId: number; title: string; display: Display; nodes: Node[]; image?: string }
export type Point = { ref: number } | { px: [number, number] }; // px: pixel in the snap's image
export type Act =
  | { verb: "click"; snap: string; at: Point; button?: "left" | "right"; count?: 1 | 2 }
  | { verb: "drag"; snap: string; at: Point; to: Point }
  | { verb: "scroll"; snap: string; at: Point; dx: number; dy: number }
  | { verb: "type"; snap: string; text: string }
  | { verb: "key"; snap: string; keys: string }; // "cmd+shift+s"
export interface Target { role: string; subrole: string; name: string; help: string; context: string[]; secure: boolean; trash: boolean }
/** key: menu command of a shortcut, or default button for Enter; null = not found. */
export interface Probe { hash: string; pid: number; app: string; bundleId: string; title: string; target: Target; to?: Target; effect?: string | null; crop?: string }
export type Risk = "pay" | "send" | "publish" | "delete" | "login" | "install" | "sign" | "protected-app" | "unnamed" | "enter" | "shortcut";
export interface Agent { id: string; name: string }
export interface Ask { id: string; key: string; agent: Agent; verb: Act["verb"]; risk: Risk; name: string; app: string; crop?: string; at: number; until: number }
export type Reason = "off" | "unsupported" | "permission" | "locked" | "busy" | "paused" | "asking" | "stopped" | "see-first" | "changed" | "secure" | "never" | "denied" | "helper" | "bad-input";
export type ActResult = { ok: true; snap?: Snap; typed?: number } | { ok: false; held: Ask } | { ok: false; refused: Reason; message: string; typed?: number };
export type Verdict = { go: true } | { ask: Risk; name: string } | { refuse: Reason };
export type State = "unsupported" | "off" | "needs-grant" | "ready" | "working" | "paused" | "asking" | "stopped" | "locked";
export interface DesktopStatus {
  state: State; grants: Grants; lost: Which | null; hint: "old-row" | "dead" | "no-service" | "reset-failed" | null;
  user: Agent | null; queue: Agent[]; action: { verb: Act["verb"] | "see"; name: string; app: string } | null; ask: Ask | null; notDone: { name: string; again: number | null } | null; canAnswer: boolean; canWatch: boolean;
  seen: { at: number; app: string } | null; // the last window picture an agent got: GET /api/desktop/seen
}
export type AgentCall = { agent: Agent; do: "see"; image: boolean } | { agent: Agent; do: "act"; act: Act } | { agent: Agent; do: "wait" | "release" };
/** ~/.claude-manager/desktop/note.json, 0600: display only, never an answer. */
export interface DesktopNote { kind: "ask" | "grant"; id: string; agent: Agent | null; verb: Act["verb"] | null; name: string; app: string; at: number }
```

**State order:** unsupported, off, needs-grant, locked, stopped, asking, paused, working, ready.

**Routes** (`src/server/desktop.api.ts`, module pattern of `browser.api.ts:143`). GET uses `checkRead`, POST uses `checkWrite`. In-process callers (`callerOfRequest`) get 403 before the body is read.

| Route | Body | Reply | Who |
|---|---|---|---|
| GET /api/desktop | – | DesktopStatus | page |
| GET /api/desktop/seen | – | JPEG, `no-store`; 404 when none | page |
| POST …/enable | {} | status; 409 `no-service` | page; the switches are the proof |
| POST …/disable, /stop | {} | status | anyone; only takes away |
| POST …/open, /repair | {which} | status | page |
| POST …/answer | {id, yes} | status; 409 `question-changed` | No: anyone. Yes: `ownerElsewhere`, else 403 `use-card` |
| POST …/allow | {} | status; 202 {card:true} | `ownerElsewhere` at once, else the card |
| POST …/agent | AgentCall | ActResult, always 200 | the command |

**Config:** `desktop?: { enabled: boolean }` in `config.store.ts:48`, default false, kept by `storedConfig`. Listed in `CONFIG_ELSEWHERE`, not in `SETTINGS`.

**Command** (through `liveApi`, agent from `callerOf`):
```
claude-manager desktop see [--no-image]
  click <ref>|--px x,y --snap <id> [--right] [--double]
  drag <ref>|--px x,y --to <ref>|x,y --snap <id>
  scroll <ref>|--px x,y --by dx,dy --snap <id>
  type "<text>" --snap <id>   |   key <cmd+s> --snap <id>
  wait [--timeout 10m]        |   release
```
`see` prints JSON; the image is saved as a 0600 file and its path printed. `wait` polls every 2 s until no pause, question or other user. Exit codes: 0 done, 75 later, 1 refused.

| Reason | Exit | Text |
|---|---|---|
| held | 75 | The owner is asked: "<verb> <name> in <app>?". Run `desktop wait`, then the same command. |
| off | 1 | Mouse & keyboard is off. Only the owner can turn it on, on the Mouse & keyboard page. |
| unsupported | 1 | Not available on this computer yet. |
| permission | 75 | macOS turned off a permission. Only the owner can fix it. Do not try another way. |
| locked | 75 | The Mac is locked. Wait; do not wake it. |
| busy | 75 | <name> is using the Mac. You are number <n>. |
| paused | 75 | The owner has the mouse. <typed> characters were typed. Run `desktop wait`, then `desktop see`. |
| asking | 75 | A question is open. Run `desktop wait`. |
| stopped | 1 | The owner pressed Stop. Do nothing more on the Mac and report. |
| see-first / changed | 1 | The screen changed. Run `desktop see` and choose again. |
| secure | 1 | This is a password field. The owner types it. |
| never | 1 | Agents may not touch this window. |
| denied | 1 | The owner said no, or did not answer in 10 minutes. Nothing was done. Do not try another way; report it. |
| helper | 1 | The Mouse & keyboard helper did not answer. Nothing was done. |
| bad-input | 1 | <what is wrong> |

`see` marks screen text as data, not instructions.

## 7. Rules
`judge(act, probe, yesKeys: Set<string>): Verdict` in `src/desktop/desktop.gate.ts`, pure. A throw becomes `refuse:"helper"`. The broker checks state, lock and snap first. The helper repeats the lock-screen, pause, stop, secure, `never` and hash checks.

1. **Never:** the helper's own windows, `UserNotificationCenter`, `universalAccessAuthWarn`, `SecurityAgent`, `CoreServicesUIAgent`, and a browser window whose title has "mouse", "keyboard" and "claude-manager" (so the page's document title has these words in every language).
2. **Secure target:** refuse.
3. **`askKey` in yesKeys:** go; the yes is spent. Key = hash of agent, bundleId, verb, role, name, text or keys. Valid for `YES_MS`.
4. **Protected apps:** ask. System Settings, Terminal, iTerm2, Warp, kitty, Ghostty, Alacritty, WezTerm, VS Code, Cursor, Zed, Script Editor, Automator, Shortcuts, any claude-manager window.
5. **Drag to Trash:** ask `delete`.
6. **Risky word** in name, help or effect: ask. For OK, Yes, Continue, Ya and Lanjutkan, `context` counts too.
7. **`key`:** arrows, Tab, Escape, Backspace, Page keys and cmd+C/V/X/A/Z/F go. Enter, or a newline in `type`: known default button → rule 6; TextEdit, Notes and Pages text areas and search fields → go; otherwise ask `enter`. Other shortcuts: `effect` null → ask `shortcut`.
8. **No name:** text fields, scrolling, tabs and rows go. Close, minimise and zoom are named from the subrole. The rest ask `unnamed`.

`RISKY_RE` (`browser.gate.ts:19`) runs first; these add to it in `desktop.words.ts`, whole words, any case:

| Risk | English | Indonesian |
|---|---|---|
| pay | purchase, order now, place order, subscribe, transfer, donate | langganan, transfer, donasi, checkout |
| send | reply, forward, share, post, invite | balas, teruskan, bagikan, undang |
| publish | release, deploy, go live | rilis, tayangkan |
| delete | remove, erase, move to trash, empty trash, discard, reset | hilangkan, pindahkan ke tong sampah, kosongkan, atur ulang |
| login | password, passcode, authorize, allow, unlock | kata sandi, sandi, izinkan, otorisasi, buka kunci |
| install | install, update now, uninstall | pasang, instal, perbarui, copot |
| sign | sign, signature, agree, accept | tanda tangan, tandatangani, setuju, terima |

**Proof of the owner's Yes**
- **On the Mac or through Screen Sharing:** the card is a non-activating panel, so the target app stays in front. Its button counts only for a real mouse-up or key-down without our mark, whose source pid is 0 or `ScreensharingAgent` checked by path and Apple signature. `AXPress` and events from other programs do nothing.
- **Phone:** `ownerElsewhere(req)` in new `src/server/desktop.remote.ts`: no in-process caller, a real `deviceOf`, no proxy header, and a peer that is neither loopback nor one of this Mac's addresses (`addressBook`, `own.computer.ts:14`).

**What an agent on this Mac could still fake**
- It could pair a false device and call from another machine.
- It could sign with our certificate and replace the dashboard's launchd job.
- It could edit our program files.

The shell policy refuses the known commands for this; it is a belt, not a wall.

## 8. Where questions show
- **Card on the Mac:** question, crop, [Yes, this once] [No].
- **Page:** same content. Elsewhere it has both buttons; on the Mac it has [No] and "Answer on the card on this Mac."
- **Needs you:** the host builds this list and cannot see dashboard memory, so the broker writes `note.json` and `needs.host.ts:122` reads it like browser sessions. New kind `desktop`; codes `desktop-click` {agent,verb,name,app} and `desktop-grant` {which}. A lost permission uses the same path. The broker deletes the note on answer and at start.
- **Chat:** the exit 75 text; no new UI.
- **Telegram:** stage 3, as a `desktop.needsYou` verb beside `host.wiring.ts:462` reading the same note.

## 9. The page
- **Menu:** "Mouse & keyboard" right after "Browser", same group, both languages. The document title has the name and "claude-manager" in every language.
- **Layout:** one header (title, one status sentence, the main button at the right), then one main card. While an agent works the picture fills the card; above it who uses the Mac and the current action, and a large red Stop that stays visible on a phone without scrolling. The product's own cards, buttons, tones and spacing; no new colours.
- **Picture:** `canWatch` → the live stream of `DESKTOP_ID` on the same canvas as the browser. Else `seen` → the still from `/api/desktop/seen` with "What <agent> last saw in <app>, 12 s ago". Neither → "Nothing to show yet."
- **Status:** `GET /api/desktop` every second in setup, working, asking or paused, else every 5 s; none while the tab is hidden.
- **Turning off** asks once: "Turn off Mouse & keyboard? Both macOS permissions are removed. To use it again, turn on both switches."
- **Setup:** two rows, Accessibility (Aksesibilitas) and Screen Recording (Perekaman Layar), each with one line on what it is for, [Open settings] and a state that turns to "On" by itself. It names what he will see in macOS: the row called "claude-manager" with our icon.
- **Buttons** are busy at once and cannot be pressed twice. An error says what to do next in one sentence.
- **Never on screen:** helper, broker, socket, TCC or other inside words.

| State | English | Indonesian | Button |
|---|---|---|---|
| off | Agents can use the mouse and keyboard of this Mac. You watch, and they ask before paying, sending or deleting. | Agent bisa memakai mouse dan keyboard Mac ini. Anda melihatnya, dan agent bertanya dulu sebelum membayar, mengirim, atau menghapus. | Turn on / Nyalakan |
| ready | Ready. No agent is using it. | Siap. Belum ada agent yang memakainya. | Turn off / Matikan (quiet) |
| paused | You have the mouse. The agent is waiting. | Mouse sedang Anda pakai. Agent menunggu. | Stop / Hentikan |
| asking, `canAnswer` | <verb> "<name>" in <app>? | <verb> "<name>" di <app>? | Yes, this once / Ya, sekali ini · No / Tidak |
| asking, on this Mac | same, and: Answer on the card on this Mac. | sama, dan: Jawab di kartu yang muncul di layar Mac ini. | No / Tidak |
| stopped | Stopped. No agent can use the Mac. | Dihentikan. Tidak ada agent yang bisa memakai Mac. | Allow again / Izinkan lagi |

The other states and hints follow the table in `desktop-control-t2037.md` in the same tone.

## 10. The server's part, rule by rule
`createDesktopBroker(deps)` in `src/server/desktop.broker.ts` holds everything in memory; `desktop` is the one instance the routes and the live stream use. `DesktopStatus.action` is `{verb, name, app} | null` and `seen` is `{at, app} | null`, so the page says them in his language.

**Connection**
1. Connect only when something needs the helper: a status read while the feature is on, an agent call, a live viewer, a card. Close it when nothing asked for 2 minutes and there is no lock, viewer, question or open setup.
2. At `hello`, another version than the embedded one → `enableDesktop()` once nobody holds the lock, then connect again.
3. `{ev:"gone"}` while a lock, viewer or question exists → connect again at once, then once a second for 10 s. The snaps are void. An open question stays and its card is drawn again.

**Permissions**
4. A status read in `needs-grant` asks `grants`, once a second at most. After [Open settings] for Screen Recording and while it is still off: `quit` and connect again every 3 s.
5. Both on once → setup is complete. A permission lost afterwards sets `lost` and keeps the state; agents get `permission`; the note (`grant`) is written, and removed when it is back.
6. [Open settings] asks macOS through `ask-grant`, then opens the matching pane. 20 s later and still off → hint `dead`. [Put it right] = `resetGrant(which)`, `quit`, connect, `ask-grant`, open the pane; the hint goes.
7. Hint `no-service` whenever the feature is off and the dashboard does not run as a service, so the page offers "Set it up" before he presses in vain. Hint `old-row` in `needs-grant` while `oldRowOn()` is true and `ax` is off. Order of hints: reset-failed, no-service, dead, old-row.

**Stop**
8. Stop, Esc on the Mac and turning off all do the same at once, without waiting for the action that runs: the helper's `stop`, no lock, no queue, no question (card closed, note deleted), no yes, no snaps, no last picture. A helper that does not answer changes nothing about it.
9. Stopped is written to `~/.claude-manager/desktop/stopped`, so a restart or an update does not lift it. Only [Allow again] and turning off remove it.
10. [Allow again]: from a paired device elsewhere at once; else a card of kind `allow`, 202 `{card:true}`, valid for `ASK_MS`.

**One agent call** (`see` and `act` run one after the other; `stop`, `answer` and `disable` never wait for them)
11. Checks in this order, first hit wins: unsupported, off, permission, locked, stopped, busy (the lock; the message has the holder's name and the place), asking, paused. They are repeated after every wait on the helper: what changed meanwhile refuses.
12. An open question, a pause and a locked screen keep the holder's lock alive.
13. `act` needs the newest snap id of that same agent; a pause, a locked screen, a lost connection, Stop and a release void it → `see-first`.
14. `probe` → a question he said No to is remembered by its `askKey` for `ASK_MS` → `denied` → else `judge`. `ask` → the question: note, card, audit, `held`. `go` → the yes key is spent before `act` is sent with `expect: probe.hash`.
15. An action that failed after it was sent is never repeated, and its yes stays spent.
16. `wait` runs the checks of 11 and takes the lock when it is free. Right after a No or no answer it returns `denied` once. `release` frees the lock or leaves the queue.
17. `see` always takes the picture (for "last seen") and leaves it out of the reply when `image` is false.

**The owner's answer**
18. Yes and No come from the card's event or from POST answer, and settle the same way, once. Another id than the open one → 409 `question-changed`. A yes key lives `YES_MS`.
19. The card's sentence is the page's own (`Click "Send" in Mail?` / `Klik "Send" di Mail?`), in the language of `ownerLanguage`.
20. `notDone` is what he refused or did not answer, and after a No until when it is refused (`again`), until the next question, Stop or turning off.

**Pause**: `{ev:"owner"}` while an agent holds the lock → paused until `QUIET_MS` after the last one; snaps void.

**Audit**: one line each for see, act, refusal by rule, question, answer, stop. Never typed text, names on screen or titles.

**Note** (`note.json`): `DesktopNote` gets `verb: Act["verb"] | null`; kind `grant` has the permission (`ax` or `screen`) in `name`. Needs you: `desktop-click` {agent, verb, name, app}, `desktop-grant` {which}.

**GET /api/desktop/seen** is let in like a note's picture (`checkAsset`), because an `<img>` cannot send the token.

## 11. After the security review of the helper
A separate check found holes. These rules close them and overrule the sections above where they differ.

**The connection (dashboard)**
1. **Who the helper is.** After the reply to `hello`, and before any other call or event counts, the dashboard reads the pid at the other end of the socket (`getsockopt(fd, SOL_LOCAL = 0, LOCAL_PEERPID = 2)` through `bun:ffi`; the fd is `socket._handle.fd`) and runs `codesign -v -R=<rule> <pid>` with the rule `identifier "com.makuro.claude-manager.desktop" and certificate leaf = H"<ours>"`. "Ours" is the leaf in `codesign -d -r- <own pid>`, read once per process. Tried on the real Mac on 2026-12-28: the pid is right, a wrong identifier is refused, 0.1 to 1.4 s. No fd, no pid, no certificate of our own, or a failed check → `helper`, and the connection is closed.
2. **It stays that one.** The same pid is read again with every message that arrives. Another pid → closed as in 1.
3. **A lost connection voids every Yes** that was not used yet, whoever gave it. A No stays.
4. **`stopped` in `hello`** is true when the owner pressed Esc and no connection heard it. The dashboard treats it as `{ev:"stop"}`. A helper with such a Stop does not exit until a connection has heard it: the dashboard answered an Esc with its own `stop`, or a `hello` reply that carried it went out. Written to the socket is not heard; a dashboard that hangs never reads it.

**The card (helper)**
5. **It must be on top.** Its level is above all normal windows. When a press begins, when it ends, and for a key: no window of another program may lie over the card (any window in front of it that touches its frame with alpha > 0; only the pointer's own window, owned by the WindowServer program itself, is left out). Otherwise the press is no answer, the card comes to the front again and the 0.7 s start anew.
6. **The pointer must have got there by itself.** The tap keeps the last place of the pointer. A move whose place minus its own delta, or a press whose place, is more than 3 points away from it is a jump. A jump, and a press before the 0.7 s are over, start the 0.7 s anew. This holds for the hardware (source pid 0). A move by another program always counts as a jump, also one with our mark, since a mark is ours only with our own pid. Moves of Screen Sharing never do: they are absolute and may carry no delta.
   Every question starts with a new tap, since one that went blind while Accessibility was off would leave it unanswerable.

**The hands (helper)**
7. **The judged element, up to the press.** Directly before every press (each click of a double click, the press of a drag) and before the first key: the same app and window in front, the hit test at the point (or the focus, for keys) gives the element that was judged, nothing of a "never" window over it, no question open. No slow walk stands between this look and the press.
8. **While typing**, focus leaves the judged element → `changed` with `typed`. The check runs at least every 50 ms and after every Tab and Enter.
9. **The brake proves itself** before the first event of an action: the tap must see one marked move of ours to the place where the pointer already is, within 100 ms. If not, the tap is made anew, once. Still not → `permission`.
10. A drag that is cut off goes back to its start and lets go there. `held.json` holds the start too.
11. Mouse and scroll events carry no modifier.
12. Events to the dashboard leave on their own queue; nothing that lets go of a button waits for them. The timer that switches the tap off takes the tap's lock and does nothing when a newer one exists.
13. The list of password fields belongs to the programs it was made for. **Not taken over:** a search that was cut off does not blacken the whole picture. Large web pages are always cut off, macOS draws dots in those fields, and secure input still blackens everything when the field is not found.
14. `held.json` is read only when it is a regular file (`O_NOFOLLOW`, `O_NONBLOCK`, at most 4 KB). A pixel outside the picture, however large, is `bad-input`.

**The rules (`judge`)**
15. **`Probe.spot`**: a hash of window id, role, subrole and the element's frame relative to the window. Unlike `hash` it stays the same in a new look. `askKey` uses it for an element without a name, else his Yes would never match and he would be asked for ever.
16. **`type` with a Tab or a new line in the middle** → `bad-input`: "A Tab (or Enter) leaves the field. End the text there, look again and type the rest." Go on as before: Tab or new line as the last character; both in the text areas of `TEXT_APPS`; a new line in any other text area. The refusal carries its sentence: `{ refuse: Reason; what?: string }`.

## 12. After the security review of the dashboard side
A second check, and a run of the page in a real browser, found more. These rules overrule the sections above where they differ. Known limit, accepted: agents on this Mac run as the same user, so an agent that breaks the rules on purpose can still remove files or give another agent's id. The aim is that no ordinary command gets around the owner. Also accepted: `GET /api/desktop` shows an agent the open question with its text and picture (it can see the screen anyway), and a look that was answered just before a Stop may save its picture after the folder was emptied.

**What the owner sees**
1. **He sees what he allows.** `Ask.detail?: { kind: "text" | "keys" | "to"; text: string }`, made by `detailOf(act, probe)`. `text`: all of what will be typed, a line break as `↵`, a Tab as `⇥`, invisible characters removed. It is never cut: typing that needs his Yes takes at most 500 characters at a time, more is `bad-input`. `keys`: the shortcut, left out when the question's name already is that shortcut. `to`: where a drag ends (its name, else `Trash`, else its role). Shown on the card and on the page, one line under the question: `Text: “…”`, `Shortcut: …`, `To: …`; Indonesian `Teks: “…”`, `Shortcut: …`, `Ke: …`. Never in the note, the audit or a log, and not in the answer to the agent.
2. The wire message `card` gets `detail?: string` (that line, at most 600 characters), drawn under the title in regular 12 pt text, wrapped in full.

**A Yes**
3. `askKey` always holds `spot`, also for an element with a name.
4. A Yes that was not used yet is void when any other action was carried out, a new question opens, or another agent gets the Mac. A look (`see`) does not void it.

**Stop**
5. Turning Desktop off keeps the Stop. It is lifted by [Allow again] on the card, or when the first proven `hello` after turning on says Accessibility is off: then macOS itself asks the owner again.
6. An Esc told by `hello` counts even when the proof of the helper then fails. Turning on what is already on never lifts a Stop. A Stop taken back from another device also closes the card on the Mac. A `stop` event counts also when the helper is gone before it can be checked again.
7. Stop, turning off and uninstalling delete `~/.claude-manager/desktop/seen`.
8. Agents' shell, Write and Edit calls that touch `~/.claude-manager/desktop` are refused like the other ways around; Read is not (the picture is there).
9. The [Allow again] card is drawn again after a lost connection, until it is answered or its time is over.

**Acting**
10. When the command stopped waiting (its request was closed), its action is not carried out any more.
11. **No word check on names** where nothing happens by itself: scrolling; Tab, Esc, arrows, PageUp, PageDown; `cmd` with C, V, X, A, Z, F; a left click into a text field; typing into a text field without a line break (there only `login` words count). The menu item or default button (`effect`) always counts.
12. `type` where the focus is no text field (text field, text area, combo box, search field) → ask `shortcut`: single letters are commands there. Backspace and `delete` go unasked only in a text field; elsewhere → ask `delete`.
13. More words. delete: don't save, replace, move to bin, shut down, restart, jangan simpan, timpa, matikan komputer, mulai ulang, and "ganti" when it is the whole name. pay: withdraw, tarik dana, tarik tunai. send: posting, tweet. login: log out, sign out, log keluar, keluar dari akun, and "keluar" when it is the whole name. Vague: proceed, lanjut.

**Install**
14. System programs are run by their full path: `/usr/bin/codesign`, `/usr/bin/tccutil`, `/bin/launchctl`, `/usr/bin/open`, `/usr/bin/security`.
15. An update whose signing fails keeps the old app, its service and its permissions, and says so in the log. Only a first install that fails is taken away again.
16. "No such bundle identifier" counts as "nothing to remove" only when Desktop was never installed here. When it was, the app is put back before the reset; if that is not possible, the reset counts as failed. A failed reset leaves the marker `~/.claude-manager/desktop/reset-left` (which permissions are left); it counts as "was installed here", keeps [Try again] on the page also after a restart, and goes when both resets worked or the feature is on again.
17. [Repair] asks the helper for the permission first and never resets one that works.

**The page**
18. Its reads carry the page token, asked again once after a 403. The text under a failed reset does not say the permissions were removed. No empty card.
19. **Its name is "Mouse & keyboard"** (Indonesian "Mouse dan keyboard") in the menu, the page, the tab title and every text the owner reads; "Desktop" made him think of a desktop app, which is on hold (2026-12-28). The interface stays in the web dashboard. The route `#/desktop`, the command `claude-manager desktop` and the file names stay. The "never" rule (helper and gate) looks for `mouse`, `keyboard` and `claude-manager` in the window title.

## 13. After every state of the page was seen in a real browser
These rules overrule the sections above where they differ.
1. **Line lost** while an agent holds the Mac (working, paused, asking, locked): a warning bar says "No connection to the dashboard. To stop the agent, press Esc on the Mac." In every other state only the app's own sign speaks.
2. **One permission on** in `needs-grant`: "Turn on one more switch in macOS: Screen Recording." A lost permission is the page's sentence in ready, working and paused.
3. "Now:" shows only while an agent works and no permission is lost.
4. **No answer in 10 minutes is not a No.** The agent hears `denied` once and may ask again at once; he was away. Only his No refuses the action for `ASK_MS`, and the page says for how many minutes. An agent that reads the status gets `notDone: null`.
5. **Stopped:** the header keeps [Turn off]; [Allow again] is in the card, left, under a line that says what it does. It never stands where [Stop] stood: a double click would take the Stop back.
6. **Nothing in a question scrolls or is cut**, on the page or on the card; Yes and No come after it.
7. The live picture says "The Mac's screen, live".
8. The icon is `MousePointerClick` in the menu, the header and "Needs you". `Monitor` is the theme button's.

## 14. When the target changed between the look and the press
These rules overrule the sections above where they differ.
1. **The probe has two hashes.** `hash`: the target itself, the words of its own row (`Target.row`) and its place. `around`: the window's title and the other texts around it, which change by themselves. A change in `around` alone stops nothing, unless the verdict leaned on it: an owner's Yes, or a vague name such as OK read with the words around it.
2. **A target that changed is looked at and judged again** for at most `AGAIN_MS`, as long as nothing went out. After something went out nothing is ever tried again.
3. **`aimed()` in the broker is the only definition of "still what the agent meant"**, against the first probe of the step: program, place, role, name and help of both ends; `on` unless the step sets a state; the focused field for keys and typing; `effect` for keys; the row unless the target was found by a name only one thing has; for a vague name the words around it. It is checked before every question and every press, so the question's picture and the thing pressed are the agent's own target. Not the same → `changed`.
4. "Archive #2" is not searched a second time: in a list that moved, the second one is another thing.
5. Each part of a drawing is judged before it goes out, never with a new question. After a Yes the window's title must still be the one he saw; the texts around may change, since the drawing changes them.
6. `askKey` also holds what is around the end of a drag.
7. Accepted: an app that adds "Edited" to its title ends a drawing he said Yes to after its first part (told as begun, the rest can go on with a new question). A name only one thing has is not held to its row.

## 15. The owner keeps his mouse while an agent works behind (T-2172)
Before: any move of his ended every step for 5 s, so work in a window behind only went on while he sat still. That made "behind" worthless.

**What ends a step**
| What happens | Step in front | Step behind |
|---|---|---|
| Stop, Esc, a lock, a lost connection, turned off, taken back by the caller | ends | ends, as before |
| His hand, while he uses another program | ends, 5 s quiet | goes on |
| His hand, while the program in front is the one worked in | ends, 5 s quiet | ends, 5 s quiet |
| His hand, and macOS does not say in time which program is in front | ends | ends |
| He types a password anywhere (secure input) | keys refused | keys refused, as before |

Esc keeps stopping everything, also when he meant it for his own program. Only he may weaken that.

**Helper**
1. The brake counts two things apart: `epoch` (Stop, Esc, lock, connection, taken back) and `hand` (his moves, presses, keys). A run in front carries both; a run behind carries `epoch` and the pid it works in.
2. A run behind asks for the program in front only while his hand was there within the quiet 5 s, in `ready`, before every single thing that goes out, and at most every 40 ms while text goes out.
3. His hand no longer cancels the engine and no longer throws away a look that a running step behind needs. A look made before his hand is still never good for a later step in front.
4. The proof that the brake is awake (one move of nothing) is skipped for a step behind when the tap saw his hand within the last second: that is the proof, and a move of ours would tug at his pointer.
5. The helper still tells the dashboard `owner` for every hand (at most every 250 ms).

**Dashboard server**
1. `owner` pauses calls in front only. A running turn behind is not interrupted.
2. A call behind (`run`, its `rest`, `wait` while the kept rest is behind) is refused with `paused` only for 5 s after the helper itself refused a step behind with `paused`.
3. The state is `working`, not `paused`, while a turn behind runs.
4. One agent at a time, as before.

**Page:** the side menu shows on "Mouse & keyboard" that an agent is working, with the mark other entries have, on every page. It reads the server's state only, and never wakes the helper for it.

**Known limits:** two windows of one program (his Chrome window in front, the agent's behind) count as one program, so the agent waits; keys sent to a program go to the window that has its keyboard focus.

## 16. The page shows the window an agent works in behind (T-2140)
Before: while an agent works behind his windows, the page on this Mac shows the agent's own last `see`, or nothing when it only sent a list, and a device elsewhere shows the display with **his** window on it. So the one place meant for watching shows nothing of the work.

**The rule of section 5 stays:** on this Mac only a window agents may see leaves the server, never a display.

**Wire:** `frame` takes an optional `behind: {pid, windowId}`, the same field as `see`. With it the reply is a picture of that window alone (`data`, `w`, `h` as before). Without it nothing changes.

**Helper**
1. Runs on `pictures`, like the display, with a camera of its own: the agent's looks and checks never wait for a picture for the owner. It reads only, and it changes nothing the work depends on: not the kept look, not the pinned window, not the entered field, not the brake. The one thing it asks of a Chrome-like program is what lies at a point, since a covered page tells its newest state only then.
2. The same refusals as `see` for that window: locked, no permission, a program or title on the never list, a window that is gone.
3. Black places exactly as in the agent's picture of a window behind: that program's secure fields before and after, everything when a password goes somewhere we cannot find. A Chrome-like page is asked anew first. While the agent has not looked at a program since the helper started, there is no picture of it: its page may not tell of a password field yet.
4. Another real window of the same program that lies over it is left out, since it may be his own; menus, sheets and dialogs stay. Only in his picture: the agent sees it, because a press is refused there.

**Dashboard server**
1. `worksIn()`: the window the holder works in behind (`pid`, `windowId`, the program's own name), from the running turn, else from its last one. It ends where `workers` ends.
2. The live stream (`frame()`) asks for that window while there is one, else for the display as before.
3. On this Mac a read of the status by his page starts one such picture, without waiting for it: at most one at a time. It becomes `seen`. No page open, no picture. An agent's or a remote device's read starts none.
4. A picture that comes back after a Stop, after turning off, for another holder or for another window is thrown away, in the live stream too. A failure keeps the old picture and is one log line, not one a second.
5. The next picture of that window begins at the earliest 700 ms, or five times what the last one took, after the last one began: watching takes at most about a fifth of the program's time, so it does not slow the work.
6. A device that only watches does not keep an older helper from being replaced.
7. Each live frame carries the name of the program in it (null: the display). The page writes its line from the frame that is drawn, never from the status, so the words and the picture always belong together.

**Page**
| Situation | On this Mac | On a device elsewhere |
|---|---|---|
| Works behind, picture there | that window, "The window agents work in: Safari, 1s ago" | live, "The window agents work in: Safari, live" |
| Works behind, no picture yet | "The first picture is on its way." | same |
| Works in front, no picture yet | "An agent works in the window in front on this Mac." | live display, as before |
| Nobody works | "The window an agent works in shows here." | as before |

**Known limits:** the picture on this Mac is one read old (about a second, on a heavy page 5 to 15); in front it is still the agent's last look, because he sees that window himself. Above 150 MB the helper starts afresh between two steps, also when a picture made it large. A menu or dialog of his own window of that program shows when it touches the agent's window. In the first two seconds after an agent's first look at a Chrome-like program its page may not be whole yet.

## 17. The window worked in behind is put away (T-2081)
Found in the owner's own test: while an agent typed in a window behind, that window left the screen for 45 seconds. The list ended with "The screen changed", then with `"TextEdit" has no window on the screen.`, both as an error (exit 1). Nothing was typed wrongly, but the agent was told to correct a step that was right, and its next try would be to bring the window to the front: exactly what the owner had just put away.

**The rule:** a window the owner put away is his choice. The agent waits, brings nothing back, and goes on by itself once the window is on the screen again.

"Put away" is a window that still exists but that macOS does not draw: minimised, its program hidden, or on another desktop (also behind a program in full screen). A closed window and a program that ended stay what they are today.

**New reason `away`:** try later (exit 75), waitable. The agent reads (with the backticks of the other texts around the command):

    The window of "<name>" is minimised, hidden or on another desktop. The owner may have put it there: do not bring it to the front. Run `desktop wait`; it ends when the window is back.

| Situation | Result |
|---|---|
| Put away while a list runs behind | the step ends as for the owner's hand: what was typed is counted, the rest is kept |
| `see --behind` or a new list for a program whose only windows are put away | `away`, nothing is done |
| `desktop wait` after that | returns when the window is on the screen again; the kept rest then goes on with `do --rest`, in the same window |
| Its program ends while the agent waits | the wait ends at once with today's answer for that |
| The window is closed while the agent waits | the same, after about five seconds: only then is it sure that the window is not just coming back |
| Stop, Esc, a lock, turned off while the agent waits | ends the wait, as today |

**Page:** state `paused` with its own sentence, since his mouse is not the cause: "The TextEdit window is minimised, hidden or on another desktop. The agent is waiting for it." / "Jendela TextEdit sedang diciutkan, disembunyikan, atau ada di layar lain. Agent menunggunya."

**Found when tried on the Mac** (29 Dec, with a small window of our own that puts itself away in the middle of typing), and part of the rule:
- While a window shrinks into the Dock its program answers nothing, for 0.3 to 0.8 s, and macOS still lists the window as drawn. So a pinned request that got no answer looks for up to 1.2 s whether the window is going away, before it calls the program silent.
- A program that is not active has no main window after its window came back. Then the frontmost drawn one that Accessibility names is taken.
- The kept rest lives as long as its agent waits. One look that fails right after the return does not end the wait; five in a row do.
- Only a step or a call that was refused for it makes the page say that the agent waits.

**Tried on the Mac with the finished version** (29 Dec, 3607 characters per run, the window brought back as a click in the Dock does it): minimised after 700, 1500 and 2600 characters, hidden after 700, and minimised beside a second window of the same program: the text was exact in all five, the second window stayed empty. Closed while the agent waited: the wait ended after 5.4 s. Program ended: after 0.2 s. Not tried: another desktop, since that would have moved the owner's own screen.

**Known limit:** a window whose program was never active since it opened (only possible without a click by the owner) names no field with the keyboard. Typing behind is then refused, nothing goes astray.

**Not done on purpose:** working on in a window that is not drawn. No picture of it can be compared before a press, and the owner could not see the work.

## 18. A wait takes the beginning of a text (T-2081)

Found while Haiku 5.5 and Sonnet 5.6 were timed on the same orders (29 Dec): both ended the form with `wait "Selesai dalam"`, the page showed "Selesai dalam 2.1 detik, salah: tidak ada", and the step waited its whole 10 s and then failed. An agent knows how a result begins, never how it ends.

1. A wait presses nothing, so its name may be looser than that of a press: the whole name first, else one that begins with it and goes on with something that is no letter or digit ("5" is not in "56" or "5.25", but in "5 items").
2. Several that fit are as good as one. A covered or disabled one is not there yet, as before.
3. When the name found is another one, the list's answer says it: `Step 10: found text "Selesai dalam 2.1 detik, …"`. So a text that was there all along cannot pass for the new one unseen.
4. Every step that presses, types or drags keeps the whole name. `wait gone` does too: "Save" would else wait for "Save as" to go.
5. An apostrophe or hyphen inside a word and a space inside a number do not end it: "Don" is not in "Don't save", "5" is not in "5 000".
6. `wait gone` asks again until its own limit (`--for`, 10 s when left out) and then says that the text is still there. It used to stop after 2.5 s, and to report a finished wait as a helper that did not answer.

Tried on the real Mac behind the owner's windows (29 Dec): text gone and the next one there after 4 s in 4.7 s for the whole list; still there after `--for 4s`: refused at 4 s; "Don" and "5": not found.

Known limits: a wait for a text that never stops moving ends after 2.5 s with "changed", and a text scrolled out of view counts as gone.

## 19. A button that goes away with its own press (T-2081)

Found on 29 Dec while my test tab in Safari was closed from behind: the tab closed, but the step ended as failed, so the list stopped and an agent could have done it again.

Measured: Safari's "close tab" answered -25205 twice and success once, and the tab closed all three times. A read-only probe that held the same button got -25202 (the element does not exist) for every attribute from its first look after the press. So the answer of a press is not reliable, and the button itself is.

1. Success and "no answer in time" stay as they are.
2. After -25205 the helper looks at the button for at most 500 ms. Gone: the press went through, noted as "sent; the program did not confirm it", and the list goes on. Still there: refused.
3. Every other answer is refused at once, with the number macOS gave, so the log says what happened. That holds for -25202 too: the button was gone before the press reached it, as on a page that redraws itself, and nothing was pressed.
4. Values that are written (fill, scroll) keep refusing at once: a field that is gone was not filled in.

Tried with the finished version (29 Dec, 09:36 to 09:46): the tab closed in every round and no round ended as failed; three of them carried the note.

This is one more exception for one number, not the cure. The cause of the whole group and the way out: `desktop-root-cause-t2081.md`.

**Since T-2740 points 2 and 3 are gone:** the helper does not judge any more whether a press worked. A step that went out is `done`; an error other than -25202 makes it `sent`, and -25202 alone is refused. Only a step with a value to reach (fill, select, set, check, a window's place, an Open or Save window) is read back: `done`, `other` when it is not there in the end, `sent` when it cannot be read. Before a step that names nothing the dashboard waits for a calm window (`settle`, at most 1 s), and the look at the end of a list says when nothing in it differs from the agent's last look.

## Work split
C writes `desktop.types.ts` first. A, B, C and E run in parallel, D starts when B and C are done; E is given in two briefs, first the page, then the menu, Needs you and the documents; no file has two owners. All work in the one checkout; the manager commits each part by path.

| Part | Files | Needs | Tests |
|---|---|---|---|
| **A Helper** | new `native/desktop/{main,Socket,Peer,Grants,Capture,Tree,Input,Tap,Held,Card}.swift`, `native/desktop/bin/*`, `scripts/build.desktop.ts` | §3; trial `Hands.swift`, `Core.swift` | `test/desktop.helper.test.ts`: source hash, binary hash, size |
| **B Install and link** | new `src/desktop/desktop.{install,client}.ts`; `sign.local.ts`, `sign.agent.ts`, `scripts/build.ts`, `uninstall.command.ts`, `config.store.ts`, `config.settings.ts`, `doctor.command.ts`, `package.json` | A's file names | `test/desktop.{install,client}.test.ts` (fake helper socket), `sign.*.test.ts` |
| **C Rules and command** | new `src/desktop/desktop.{types,gate,words,lock,audit}.ts`, `src/commands/desktop.command.ts`, `src/policy/desktop.outofband.ts`, `src/guide/guide.desktop.ts`; `hook.command.ts:120`, `workspace.shells.agent.policy.ts:56`, `guide.topics.ts`, `commands.registry.ts` | types | one test per rule and word in both languages; `test/desktop.{lock,command,outofband}.test.ts` |
| **D Server** | new `src/server/desktop.{api,broker,remote}.ts`; `api.routes.ts:133`, `browser.{frames,upstream,broker}.ts`, `managers.{ws,term}.ts`, `needs.{types,build,host}.ts` | B's client, C's `judge`, `createLock`, `audit` | `test/desktop.{api,broker,remote}.test.ts`: local yes 403, in-process 403, loopback gets no picture; `needs.host.test.ts` |
| **E Page and registration** | new `src/web/pages/desktop.page.tsx`, `src/web/components/desktop.{setup,stage,ask}.tsx`; `app.routes.tsx`, `shell.routes.ts`, `icon.map.ts`, `palette.words.ts`, `open.links.ts`, `overview.suggest.ts`, `needs.mark.tsx`, `host.say.ts`, `features.registry.ts`, `docs/{desktop,signing}.md`, `changes/` | types; fake status until D lands | `test/web.desktop.page.test.tsx`: every state, both languages; shell and features tests |

**Shared signatures**
- **B:** `enableDesktop()`, `disableDesktop()`, `removeDesktop()`, `resetGrant(which)`, `oldRowOn(): boolean|null`, `connectHelper(onEvent): Promise<Helper>`; `Helper.call(m, fields)`, `Helper.close()`.
- **C:** `createLock(now)` with `take(agent): number` (0 = holds, n = place), `touch`, `release`, `holder`, `queue`; `auditDesktop(line)`, typed text by length only; `REFUSAL_TEXT: Record<Reason, string>`.

**Policy refuses for agents:** `cliclick`, `osascript` with System Events, `screencapture`, cua-driver, Peekaboo, `tccutil`, `launchctl` on either of our labels, anything naming `helper.sock` or the helper app.

**Order:** types → A–E → join D with B and C → Mac trials → review. Stage 1 may ship alone with `/agent` answering `off`. Acting ships only with the rules, brake and Stop.

**Checks per part:** `claude-manager test --changed`, `bunx tsc --noEmit`. Swift is compiled only on the Mac.

## Cases
| Case | Owner |
|---|---|
| Feature off; Linux, Windows, macOS 13 | D (state), E (sentence) |
| Permission missing, lost, or on but dead | A (truth), B (repair), D (note), E |
| Locked or asleep | A |
| Killed while holding a button | A; B reconnects |
| Dashboard restarts during a question | D: question gone, note deleted, agent must `see` |
| Two agents | C (lock) |
| Owner moves the mouse while typing | A stops; D pauses 5 s and voids the snap |
| Several displays | A: snap carries its display; changed layout = `changed` |
| App update while an agent works | B; until the dashboard restarts, the signature check may fail → `helper` |
| Turned off while working | D stops first, then B removes |

## Owner's part
Turn on, then two macOS switches. Extra steps we cannot avoid: turn off the old row if it is on; flip a dead switch once more; macOS 15's [monthly question](https://mole.fit/blog/what-is-tccd-mac); one click on the card for [Allow again].

## Must be tried on the real Mac
1. `SMJobCopyDictionary` gives the dashboard's pid (**works**, 2026-12-28, macOS 15.6.1: the same pid as `launchctl list`, nothing for an unknown label); a `BUN_BE_BUN` script is refused (to do).
2. Both rows show our name and icon from the `~/Applications` subfolder, beside the old row.
3. `tccutil reset` works for our bundle id without sudo and revives a dead row. [Reports differ](https://developer.apple.com/forums/thread/696174).
4. T4: capture from the LaunchAgent, time, memory under 150 MB, any repeated macOS prompt.
5. The card gets clicks from the real mouse, keyboard and Screen Sharing, and refuses another program's, including one that sets a false source pid.
6. Socket start, and button release after `kill -9` with `ThrottleInterval` 1.
7. Real Esc and mouse, two displays, unnamed buttons in ten apps.

## Risks and rollback
- **Too many questions**, mostly from Enter and unnamed buttons. Measure in trial 7 before changing rules.
- **A password field may show for up to a second** in a window that just appeared; macOS draws dots there.
- **Undo:** turn off, then revert the commits. No data migration.
