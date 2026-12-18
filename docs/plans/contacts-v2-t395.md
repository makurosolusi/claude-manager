STATUS: DONE: I've designed Contacts v2 and found both causes in the code. I couldn't check the live state on this computer: reading ~/.claude-manager was denied.

**Diagnosis**
1. **Why the 403.** office.localhost:5858 is the laptop's ssh tunnel to office (src/nodes/remotes.service.ts:12). The access gate accepts it as the owner's tunnel (src/server/access.guard.ts:103, src/server/write.guard.ts:47). But `refusePeers` also requires `isLocal` (src/server/peers.api.ts:40). That check only passes when the Origin host is `127.0.0.1` or `localhost` and the port is office's own 5757 (src/server/claude.auth.api.ts:30, write.guard.ts:13). A tunnel fails both. Paired phones are refused on purpose too (test/peers.api.test.ts:73). The page shows the error as raw text because contacts.page.tsx:39 never calls `isLocalOnly` (src/web/lib/remote.only.ts:47).
2. **Why office isn't linked.**
   - The only automatic link runs from the laptop to its own nodes over ssh (src/nodes/nodes.host.ts:103, src/nodes/nodes.autolink.ts:42-51). No code links office and noc-1 to each other.
   - The laptop-to-node link needs three things:
     - the node runs 3.26.0 or newer, which has `peers` (autolink.ts:29). Inferred: noc-1 was on 3.21.0 (brain b12).
     - the relay is 0.6.0 or newer (src/peers/peers.relay.ts:66). Not checked, because the live server is off-limits.
     - office's host is running and checking the relay (src/peers/peers.host.ts:45, src/peers/peers.inbox.ts:53).
   - A failed link only writes a line to the host log, then retries with growing waits up to 6 h, kept in memory (autolink.ts:67-70). Nothing shows in the UI.
3. **Side finding.** "mine" vs "contact" is stored but never enforced. Any friend can call or wake any manager whose project isn't hidden (src/peers/peers.answer.ts:35, src/peers/peers.thread.ts:71).

**Not checked.** Globbing ~/.claude-manager was blocked with this message: "claude-manager: this is the owner's alone (the Telegram channel, the feedback tokens and their settings, and updating Claude Code on the remotes); only the owner does these, on the Settings page. Stop this step and report it to your manager or the owner."

### Details

**Design**
- **Who counts as the owner off this computer.** The request must pass the existing checks: session token, same origin, and not an agent (`checkRead`/`checkWrite`; agents still get 403 at peers.api.ts:41). It must also come from one of three places:
  - this computer (`isLocal`)
  - a registered ssh tunnel (`isTunnelRequest`)
  - a paired device (`deviceOf(req)`, src/server/devices.store.ts:203). The `cm_device` cookie is only issued after a one-time pair code shown on this computer.

  This applies to every route, including invite, join, block, unlink and hide.
- **Encryption.** Keep what is already built (src/peers/peers.crypto.ts:64-94): Ed25519 signatures, X25519 key agreement, HKDF-SHA256 and AES-256-GCM over WebCrypto, with a random 96-bit nonce per message. No new dependency, and keys never leave the claude-manager process. There is no forward secrecy (later, if wanted). Spec: https://wicg.github.io/webcrypto-secure-curves/
- **Own devices link to each other with no ssh and no relay change.**
  1. At each 10-minute sync (peers.host.ts:48), "mine" devices send each other a `roster`: the ids of their own devices.
  2. When a device sees an own device X it isn't linked to, whichever of the two has the smaller id makes a "mine" invite. It sends it as `intro{for:X, link}` to the device that told it about X.
  3. That device passes the invite on to X.
  4. X joins only if the sender is "mine", the inviter inside the link is the id that was named, and the owner never unlinked it (`wasUnlinked`). It then joins as "mine".

  The existing invite proof is reused, and accepting it creates the relay link (feedback-server/src/peers.store.ts:90).
- **Friends.**
  - Invite by code or QR (reuse `qrPath`, src/web/components/telegram.qr.tsx:11), plus a `#/contacts?join=` link that fills in the code.
  - After a friend joins, the inviter side keeps them "pending" until the owner taps Accept. Pending messages are dropped.
  - Cancelling an invite deletes it here, and the relay link is removed if that friend joins later.
- **Data in peers.db.** Columns are added only if missing, checked with `PRAGMA table_info`:
  - `contacts.state` (`'active'` by default, or `'pending'`)
  - `contacts.perms`, JSON `{directory, call, projects}`. Empty means the default for the trust level: own devices get everything; friends get chat only.
  - `contacts.via`: which device introduced it
  - one meta row per node, `autolink:<node>` = `{at, ok, reason, retryAt}`

  The existing hidden-projects list stays as "hidden from everyone".
- **API** (`/api/peers`, owner check above):
  - `GET` adds `state`, `perms` and `via` per contact, plus `invites[]` and `linking[]`.
  - New `POST` routes: `accept{device}`, `perms{device, directory?, call?, projects?}`, `cancel{invite}`.
  - Decline uses the existing unlink.

**UI** (in the style of the Tailscale machines page)
```
Desktop
Contacts                            [Add device ▾][Refresh]
[Devices] [Conversations 3]                 (Add: My device | Friend | Join)
MY DEVICES (3)
● air-malik  #7K3Q  This device      2 projects
● office     #M2PA  Mine · Online    via SSH       >
○ noc-1      #Q9X1  Linking… needs 3.26+ · retry 14:20
FRIENDS (1)
● budi-mbp   #A1B2  Chat · 1 shared project        >
REQUESTS (1)  rina-pc #C3D4 wants to link [Accept][Decline]
PENDING INVITES  Friend · ends 18:05 [Show QR][Cancel]

Contact detail (side panel; on phone a full-screen sheet)
budi-mbp #A1B2 · Friend · Seen 5m ago
Permissions  [x] Chat with me (always)
             [ ] See shared projects
             [ ] Talk to my managers (uses your tokens)
Shared projects  [x] cm-feedback  [ ] office-app
Managers     kambing@cm-feedback  Working  [Call]
Danger       [Block] [Unlink]

Phone (one column, rows ≥44px, bottom sheet)
Contacts   [+]
My devices ▸ office ● / noc-1 ⚠
Friends    ▸ budi ●
Empty state: "No devices yet. Your remotes link by
themselves. [Add a friend]"
```

**Summary for the owner (Indonesian)**
- Error 403: Contacts hanya mau dibuka di komputer itu sendiri; lewat tunnel atau HP ditolak.
- Perbaikan: HP yang sudah di-pair dan tunnel milikmu dianggap pemilik.
- Office belum terhubung ke laptop atau noc-1 karena auto-link hanya jalan dari laptop lewat ssh.
- Kegagalan auto-link tidak terlihat di layar; noc-1 kemungkinan masih versi lama tanpa `peers`.
- Baru: perangkatmu saling kenal sendiri lewat perangkat yang sudah terhubung, tanpa ssh.
- Teman: undang lewat kode atau QR, kamu tekan Terima, defaultnya hanya chat.
- Per teman ada saklar: lihat proyek, ajak bicara manager, pilih proyek mana.
- Bisa diputus kapan saja; chat tetap terenkripsi ujung ke ujung.

**Plan** (one worker at a time; tests with `bun test <file>` and `bunx tsc --noEmit`)
- **T1. Owner check.** In src/server/peers.api.ts:39, `refusePeers` accepts `isLocal || isTunnelRequest || deviceOf`. In contacts.page.tsx, show a friendly panel when `isLocalOnly` is true. Tests in test/peers.api.test.ts:
  - tunnel and paired cookie get 200
  - LAN without a cookie gets 401 or more
  - an agent still gets 403
- **T2. Store.**
  - src/peers/peers.db.ts: the new columns.
  - src/peers/peers.contacts.ts: state, perms, via.
  - new src/peers/peers.perms.ts: `effectivePerms` and `mayReach(contact, project, "dir"|"call")`.

  Enforce it in peers.answer.ts:32-35, src/peers/peers.directory.ts:49, src/peers/peers.thread.ts:71-84 and src/peers/peers.wake.ts:46. Tests: test/peers.policy.test.ts and test/peers.chat.security.test.ts.
- **T3. Requests.**
  - src/peers/peers.invite.ts:88: a friend's join is saved as pending.
  - src/peers/peers.inbox.ts: drop messages from pending contacts.
  - `accept` and `cancel` go in src/peers/peers.link.ts.

  Tests: test/peers.link.test.ts.
- **T4. Linking own devices.**
  - new src/peers/peers.mesh.ts: `roster` and `intro`, handled in inbox.ts before messages are stored; roster sent from peers.host.ts.
  - src/nodes/nodes.autolink.ts: write the `autolink:<node>` meta row.

  Tests: new test/peers.mesh.test.ts, and test/peers.autolink.test.ts.
- **T5. API and CLI.**
  - src/server/peers.api.ts and src/server/peers.api.write.ts: the new routes.
  - src/control/ops.catalog.ts and src/peers/peers.command.ts: `peers accept|allow|cancel`.

  Tests: test/peers.api.test.ts and test/control.parity.test.ts.
- **T6. UI.**
  - src/web/lib/peers.client.ts
  - src/web/pages/contacts.page.tsx
  - src/web/components/peers.contact.card.tsx (rows)
  - new src/web/components/peers.contact.detail.tsx
  - src/web/components/peers.invite.tsx (QR plus the `?join=` link)

  Docs: docs/managers.md, src/guide/guide.peers.ts and CHANGELOG.md. Test: test/peers.join.web.test.tsx.

**Risks**
- An own device that gets compromised can introduce a stranger as "mine". The answer is to only accept introductions from "mine" devices, show "via X" with a notice, and allow unlink at any time.
- Existing friends lose the ability to call your managers (secure default); this goes in the changelog.
- A paired phone becomes as powerful as this computer for Contacts.
- Rollback: revert per task. The new columns are additive and an empty `perms` means the trust defaults.

**Question for the owner:** should a paired phone also be allowed to Invite and Unlink, or only read and chat? I planned "allowed".

**Outside this design:** reports between own devices still travel over ssh (`nodes ask` and `nodes inbound`, src/nodes/nodes.peer.route.ts:5-7). Moving them to the relay needs its own task.

Sources: [W3C Secure Curves spec](https://wicg.github.io/webcrypto-secure-curves/), [Igalia: Ed25519 in Chrome](https://blogs.igalia.com/jfernandez/2025/08/25/ed25519-support-lands-in-chrome-what-it-means-for-developers-and-the-web/)