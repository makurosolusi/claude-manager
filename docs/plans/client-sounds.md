# Sounds ring where the owner is (T-1519)

The owner works mostly from another device (a browser on a laptop or phone), but nearly every notice sound is played by the computer
that runs the host: `sounds.hook.ts`, `browser.chime.ts` and even the test button. Only peer messages ring in the tab, and only with
the built-in sound at a fixed volume.

## What he gets

- Every sound event rings in the dashboard page he has open on another device, with the sound and the volume he chose.
- The test button plays where he clicks it.
- Nothing to set up. One tab per browser rings; a page on the host's own computer stays silent because the computer already plays.
- The host's computer keeps playing as today, also with no page open: he may be sitting there. A sound is never lost to a guess about
  where he is.
- A page may not make sound before its first click (a browser rule). A closed page or a locked phone stays silent. Settings says so in
  one plain sentence, only on a page where it matters.

## Design

1. **One decision.** What rings, and when (off, sleep mode, quiet hours, burst), stays decided where it is today. The page plays exactly
   what the host's computer plays, never more.
2. **Frame.** `{ type: "sound", id, event, soft, port, at }`, sent to all owner tabs like `peerMessage` (`host.event.types.ts`,
   `host.dispatch.ts`, `managers.hub.ts`). It carries no text, path or project name. Older pages ignore it.
3. **From the hook.** `hook sound` starts the local player first, as now, then tells the host with one new verb, `sound.rang`
   (`{ event }`), with a timeout of at most 300 ms. No host, an older host or any failure: silent, exit 0, nothing printed. A machine
   without a sound player still tells the host. The host accepts only known events and limits the rate. The verb must not start a host.
4. **From the dashboard server.** The browser chime tells the pages by the same way.
5. **Peer messages.** `peerMessage` keeps its own path; it only changes to the shared player, so it uses the chosen sound and volume.
6. **The sound itself.** `GET /api/sounds/file?id=<sound id>`: same session rule as the other reads, only ids of the catalog (regexp and
   `resolveSound`, no paths), size cap, right content type, `nosniff`, `private` caching. Chrome cannot decode AIFF (all macOS system
   sounds are 24-bit big-endian PCM), so uncompressed AIFF and AIFF-C are turned into WAV in a small pure function. If the browser cannot decode what it
   gets, it plays the event's built-in sound.
7. **Shared web player** `src/web/lib/sound.ring.ts`: same-computer rule, unlocked audio, once across tabs, volume, soft, decoded sounds
   kept in memory. Its burst key is its own, so an ended turn never swallows a message. Turn ended and all tasks done of
   several chats at the same moment ring once.
8. **Settings › Sounds.** Test plays in the page on another device and on the computer when the page is on that computer. One line under the title says where sounds play.

"On the host's own computer" is the dashboard server's answer in the socket's `ready` frame (`own`, `own.computer.ts`), so a LAN or Tailscale address or `<machine>.local` counts too; without one, a loopback name at the dashboard's port.

## Not now

Web push for closed pages; a switch per device. Telegram already reaches him when nothing is open.
