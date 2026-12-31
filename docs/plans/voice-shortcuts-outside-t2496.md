# Voice shortcuts while another app is in front (T-2496, stage 2 of T-2494)

Status: designed 31 December 2026; P1 to P6 are built and shipped in 3.37.0. Way A stands: both halves of the trial (section 6) passed.

**Decided by the manager**

- On by default, with one switch in Settings › Shortcuts: no character is taken from another app, and one click undoes it.
- The trial uses a recorded sentence as the microphone, so nobody's voice is recorded. Its page half runs first, because it can kill way A by itself; the key half needs an unlocked screen.
- The listener is a **program of its own** (`native/keys`, about 100 KB per processor type), not a part of the Mouse & keyboard helper. It then waits for nothing in that engine, and an update of it never touches the permissions the user gave Mouse & keyboard. Nothing of stage 2 is installed before all of it is there.
- The sign is a **small pill at the top centre of the screen, under the menu bar**, not a menu bar item. A menu bar item is out of sight in every full-screen app and behind a notch or a crowded menu bar, and no sign means no microphone, so the key would fail there. The pill floats above every app and every full-screen space, shows a red dot, what runs and the running time, and a click on it ends the recording. It never takes the keyboard focus. No sound: the microphone would hear it.
- The page says in the user's language what the sign shows (`say`), because the page knows it. The host has only two texts of its own: opening the dashboard, and a page that does not answer.
- `lost` (screen locked, a click on the sign) ends whatever runs. Missed beats end only what an outside key began, and never on the page in front.
- The listener runs only beside the installed service, so a test copy never takes the keys from it.

**Trial, page half: passed (31 December 2026, Chrome on macOS 15.6.1, a made-up tone as the microphone, screen locked)**

| Page | Starts | Microphone open after | First sound after | Timers |
|---|---|---|---|---|
| hidden behind another tab | 10 | 17-31 ms | 97-112 ms | 1 per second |
| the same, hidden for more than 5 minutes | 10 | 25-37 ms | 105-126 ms | 1 per second while recording |
| hidden, never clicked and without focus (sound allowed by a switch) | 11 | 10-91 ms | 89-135 ms | 1 per second while recording |

- A socket message reached the hidden page in 0-6 ms; a stop took 1-5 ms.
- A recording of 75 s in a hidden page had 251 slices and no gap over 0.31 s, so slices and an audio worklet are safe clocks; `setInterval` is not (200 ms became 1 s).
- Still open: a real microphone, and a window covered by another app (the locked screen already counts as hidden).

**Trial, key half: passed (31 December 2026, macOS 15.6.1, unlocked screen, Calculator in front).** The listener that ships gets all four keys (⌃⌥V, ⌃⌥⇧V, ⌃⌥⇧E, ⌃⌥⇧S), and a second one asking for them is told `-9878`, so "used by another app" can be shown. Press and release arrive in order every time: a hold of 1 s was told as 1,002 ms, one of 2 s as 2,004 ms, and five quick presses each had their release. macOS asked for nothing. The key pressed was ⌘C, claimed by the listener for the trial, because the Mouse & keyboard engine asks the owner before it presses a chord it does not know. Still open, and only a person can tell: the four keys pressed by hand, with a real microphone.

## 1. Ways compared

- **A. Mac listener, page records.** Small Swift file plus a host relay. Risk: Chrome's background mic. User: nothing.
- **B. Mac listener also records.** Works in every browser and with the dashboard closed. Needs a new macOS **Microphone** permission (one click) and a second recorder. Conversations still need the page.
- **C. Chrome extension.** User installs it. [Suggested global keys are only Ctrl+Shift+0-9](https://developer.chrome.com/docs/extensions/reference/api/commands), and no release event is documented, so no hold-to-talk.
- **D. Installed web app.** May play sound without a click. I found no way for it to hear outside keys (not checked fully).

## 2. Recommendation

**A.** If the trial fails on the background mic, build B for dictation; the listener and relay stay the same.

**Default outside key: the same key plus Control.** ⌃⌥V dictate, ⌃⌥⇧V conversation, ⌃⌥⇧E end, ⌃⌥⇧S replies. ⌥V keeps typing √ elsewhere, and changing a key changes both. The page ignores Ctrl+Alt chords, so nothing fires twice. Pausing a reply (⌥⇧P) stays page-only.

On by default, with one switch in Settings › Shortcuts.

## 3. The cases

1. **Tab in background.** The page records. Words land in the message box of the chat open there and are not sent. Proof: the pill with the running time (click stops it), and the orange dot.
2. **Dashboard closed.** The key opens the dashboard. Nothing records; he presses again.
3. **Several tabs or devices.** Only pages on the computer where the key was pressed count. First the one already recording or talking, else the one used last. A press is never retried on a second page.
4. **Laptop keyboard, chat on the office Mac.** The laptop's claude-manager hears the key and passes it through its tunnel. The office host picks the page opened through that tunnel's port (P6). Without claude-manager on the laptop, or with the page opened by its network address, the key does not work.
5. **Mic not allowed.** The pill says "Microphone not allowed"; a click opens the dashboard, where the browser asks. macOS has nothing to deny the listener. Firefox and Safari show "Bring the dashboard to the front". A mic request answered after its press ended is closed at once.
6. **Key already held.** Settings shows "Used by another app" or "Used by macOS" beside it, with Change. Only an app that registered the key exclusively is detected (tried on 31 December with two programs). One that did not loses the key to us while the listener runs, without a message: accepted, because the sign shows who took it, and the alternative is that both react. A refused key is tried again every 5 s.
7. **Release lost.** The recording ends on the release message, on socket close, or after 6 s without a beat from the host. That check runs on recorded data arriving, not on a timer. The 5-minute cap stays as a backstop.
8. **Locked or switched off.** Locking removes the keys and ends any recording or conversation started from outside. Switched off means no listener process.

**No sign, no mic:** the host sends beats only while the listener confirms its sign is showing.

## 4. Data and message path

Key → listener → host → one page → `voicePress()` → state back to host → sign.

```ts
// host → listener, JSON lines on stdin; it exits when stdin closes
{ set: [{ id, code, mods: ("ctrl"|"alt"|"shift"|"cmd")[] }] }
{ sign: { kind: "on"|"note"|"off", text? } }
// listener → host, stdout
{ ev: "key", id, down } | { ev: "taken", id, why: "app"|"system" }
{ ev: "locked", locked } | { ev: "sign", on } | { ev: "stop" } | { ev: "open" }
// host → page
{ type: "vkey", press, action, down, lost? } | { type: "vbeat", press }
// page → host
{ type: "vkeyed", press, state: "on"|"paused"|"off"|"blocked"|"none", say? }
```

New config key: `shortcutsOutside: boolean`, default true. No migration.

## 5. Steps

**P0. Trial** (section 6).

**P1. One table, shared types**
- `src/shortcuts/shortcuts.defaults.ts` (new): move `DEFAULTS` here from `src/web/lib/shortcuts.keys.ts:13`, and add `outsideKey(chord)`.
- `src/web/lib/shortcuts.keys.ts`: import it.
- `src/shortcuts/shortcuts.config.ts`: add `shortcutsOutside`.
- `src/server/managers.types.ts`: the three frames.
- Test: `test/shortcuts.outside.test.ts` (new). An override changes both keys.

**P2. Listener**
- `native/keys/*.swift` (new): exclusive Carbon hot keys, lock watch, the pill.
- `native/keys/bin` (committed, because Linux cannot compile Swift): `keys` for both processor types, `version`, `binary.sha256`; built by `bun run build:keys` (`scripts/build.keys.ts`, new).
- `scripts/build.ts`: the macOS releases carry it. `src/server/keys.child.ts`: starts this program instead of the helper.
- Test: `test/keys.program.test.ts` (new). It was built from the committed sources; on a Mac it exits when stdin closes and reports a taken key.

**P3. Host**
- `src/server/keys.types.ts` (done): what the listener and the host say to each other.
- `src/server/voice.outside.ts` (new): page choice, press ids, beats, opening the dashboard.
- `src/server/keys.child.ts` (new): copies the listener into a folder per version, starts it, restarts it once.
- `src/server/managers.term.ts`, `src/server/managers.ws.ts`: keep the Host port at upgrade; route `vkeyed`.
- `src/commands/dashboard.command.ts:147`: start unless read-only; stop on exit.
- Test: `test/voice.outside.test.ts` (new). Two tabs give one press; a tunnel page is ignored for an office key; a lost sign stops the beats.

**P4. Page**
- `src/web/lib/voice.outside.ts` (new): check mic permission, call `voicePress`, answer, end on missed beats, close a late mic.
- `src/web/components/speech.controls.tsx:129`: mount it.
- `src/web/lib/mic.record.ts`: ask for data slices on outside presses; never drop a clip as quiet when level readings were sparse.
- Test: `test/voice.outside.page.test.ts` (new), plus `test/mic.record.test.ts`.

**P5. Settings and docs**
- `src/web/components/shortcuts.settings.tsx`: the switch, the outside key, "used by".
- `docs/dashboard.md`, `docs/configuration.md`, `CHANGELOG.md`.
- Test: `test/shortcuts.settings.test.tsx`.

**P6. The laptop's keys reach a dashboard opened through its tunnel**

*Why it matters:* on 30 December the office dashboard was open through the laptop's tunnel (nine connections held by Tailscale's ssh, none by a program on this Mac), while this Mac's screen was locked. Without P6 the keys fail exactly where the owner works in the evening.

*Shape.* Every host already has the rules for one listener (`createOutside`). The remote dashboard makes one more set of those rules for each laptop that is linked, and that set sees only the pages opened through that laptop's port. The laptop decides which dashboard a press goes to; the remote decides which page.

```ts
// laptop → remote, on /api/managers/ws?link=keys after hello
{ type: "vlink", n, ev: KeysEvent }        // key | locked | sign | stop; n counts these up from 1
{ type: "vlink", browser: boolean, tabs } // a browser on the laptop is connected to this port; tabs = the count it was asked at
// remote → laptop
{ type: "vlink", sign: KeySign }           // show this
{ type: "vlink", open: true }              // open the dashboard at the laptop's port
{ type: "vlink", n, busy, tabs, pages: { mic, talk, ago }[] } // after every event and every change; n = the last event seen;
                                           // tabs goes up when a page comes or goes at the port; ago: null = never used
```

*Signing in.* `GET http://127.0.0.1:<localPort>/api/session` gives the token and a new field `links: true`; without that field (an older version, read-only) there is no link, and it is asked again every minute, because the remote can update itself while the tunnel stays up. Then the socket with `Host` and `Origin` of `127.0.0.1:<localPort>`, and `hello`. Both pass today's tunnel checks; nothing in the guards changes. The remote refuses the link socket (403) when it is read-only, or the connection is not a tunnel's or uses the dashboard's own port number. `hello` carries a lasting id of the Mac as `page` (a hash of its hardware id, so a cloned Mac has another one). A reconnect therefore replaces its own dead link instead of blocking it, and a laptop whose dashboard restarted while its tunnel stayed up gets its open pages back. A link socket is not a window, gets no `changed` frames and is never given a reply to read.

*The laptop.* It learns of its tunnels from `remotes.subscribe` and links to each connected one, only while its own listener runs.
- A press goes to the dashboard that is busy with an earlier press; else to the best page of all, by the same order as today (recording or talking first, then used last); no page anywhere: its own dashboard opens, as today.
- The release goes where its press went.
- Only the dashboard that got the last press may show a sign. A click on the sign goes there too.
- Locked goes to all.
- No `vlink` answer to an event within 2 s: the link is closed and made again, so a dead line never swallows the keys.

*Which laptop.* Two laptops may use the same port to one remote, and all their connections look alike there (they come from the same Tailscale process, checked). So a link counts only while a browser on that laptop is connected to that port (`lsof`, asked when the number of pages changes and at most every 30 s otherwise). The answer is yes, no or unknown (not asked yet, or the check failed). A link's pages count only when it said yes and every other link on its port said no, because a key on one laptop must never open the microphone of the other. Pages that outlive their link (the tunnel stands, its laptop's line is gone) belong to nobody until that laptop is back or they close. A page that just came belongs to nobody until its laptop has answered for the new `tabs`, so an old answer can't claim another laptop's page. A tunnel on the remote dashboard's own port number has no pages, because they would look like the remote's own; the app already refuses such a port.

*When the line drops.* It is made again after 5 s, then with growing pauses up to 60 s; all links close when the stream of tunnels ends. The remote ends what ran (`attach(null)`), the page ends by itself after 6 s without a beat, the laptop takes its sign away.

- `src/server/voice.outside.links.ts` (new): the laptop's side.
- `src/server/voice.outside.linked.ts` (new): the remote's side.
- `src/server/voice.outside.ts`: `here` as an option; `pages()`, `busy()` and the page order for others.
- `src/server/managers.ws.ts`, `managers.types.ts`, `managers.term.ts`, `dashboard.api.ts`, `dashboard.command.ts`: the link socket, the frames, the field, the start.
- Test: `test/voice.outside.links.test.ts` (new): rules with fakes, and two real hubs with a plain TCP forward between them.

Not covered: a page opened by the computer's network address instead of the tunnel, and Linux or Windows laptops (no listener there).

**Parallel split:** P0, then P1, then P2, P3 and P4 together, then P5 and P6 together. No file is in two parallel groups.

**Check for each piece:** `claude-manager test --changed` and `bunx tsc --noEmit`.

## 6. The trial

A throwaway Swift hot-key program, started as a child of a test LaunchAgent, plus a local test page in Chrome over a WebSocket. The server starts the mic by itself, 10 times in each state, while a sound plays:
- window covered by another app;
- another tab selected;
- hidden for more than 5 minutes.

The owner allows the mic once for the test page and presses the key 10 times, releasing the letter first in half of them and the modifiers first in the rest.

**Pass:** all 30 starts give audible sound within 500 ms, all 10 releases arrive within 500 ms, and macOS asks for nothing.

**Fail:**
- Silent or waiting mic: go to B.
- Missing releases: outside keys become press to start, press to stop.
- No key in the service child: start the listener as its own LaunchAgent.

## 7. Risks and rollback

- Two laptops using the same port look alike to the office host: P6 lets neither win while both have a page open there. A second computer without the link (an older version, Windows, Linux) is not noticed. The same goes for the seconds after the office dashboard restarted, until the second laptop's line is back: waiting for it would cost every single laptop its keys for that time; and for a page that the second laptop opens while only its line is down. When one of two laptops leaves for good, the pages the other one had open then need a reload, because nobody can tell whose they were.
- ⌃⌥ is also VoiceOver's modifier (from memory).
- Secure password entry may block the keys.
- Rollback: the switch ends the listener at once. Reverting P2 to P6 leaves the in-page keys untouched.
