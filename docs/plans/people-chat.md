
# People chat (#311, T-985)

**Goal.** Two people whose devices are already linked write to each other: text, pictures, files up to 10 MB, later secrets. No agent reads it.

**Assumptions.** The running workers have merged. The relay runs this repo's limits. The host is running.

## Recommendation
Build a new module, `src/people/`, with its own database, envelope version and routes. It reuses the linked contacts, relay calls and long poll. Stage 1 already encrypts each message with one-time keys, because secrets need that and adding it later would mean a second protocol change.

## 1. Separation
- **Envelope `v: 2`.** The relay accepts any integer version (`feedback-server/src/peers.queue.ts:19`).
- **Receiving.** `peers.inbox.ts` branches on `v === 2` right after the blocked/pending check (`:45`), before `open`, `recordMessage` and `routeMessage`. An error there is logged and never stops the manager inbox.
- **Capability first.** Each device sends every active contact a `hello` (public keys, `caps: ["text","file"]`), at most daily until answered. Nothing else goes out before the other side's hello arrives.
  - If the relay saw the contact 15 min after our hello and none came back, show: "Nabila's claude-manager is too old for chat. Ask them to update. Your message is kept here and goes out after that."
- **Storage.** `~/.claude-manager/people-chat/chat.db` and `files/` (folder 0700, files 0600, `secure_delete` on). `/api/peers/search`, the reply desk and Telegram read only `peers.db`.
- **Agents kept out:**
  - Routes reuse `refusePeers` (`src/server/peers.api.ts:69`).
  - `policy.vault.ts:15`: add `people-chat`, and `peers` (it holds the identity keys, unprotected today).
  - `policy.telegram.ts:29,44,109`: the always-deny rule also covers `/api/people-chat` and the folder.
  - `browser.command.guard.ts`: agents may not open the dashboard's own port.
  - `drive.target.ts:170`: snapshots skip anything inside `data-drive="private"`. Today they list the text of links and buttons.
- **Host events carry no content**, only `{ type: "peopleChat", sound, port, at }`.
- **Limit.** Agents run as the same OS user. This stops normal access, not a program built to get around it.

## 2. Encryption

| Option | Result |
|---|---|
| Static keys (today) | A leaked key opens every old message |
| **X3DH per message (pick)** | One-time keys, no session state, any arrival order |
| Double Ratchet | Heals faster, but needs session state and skipped keys, or a new dependency |

**Pattern:** Signal's [X3DH](https://signal.org/docs/specifications/x3dh/), run once per message, with WebCrypto X25519, HKDF-SHA256 and AES-256-GCM.
- IK is the pinned box key. `KM = 0xFF×32 ‖ DH1 ‖ DH2 ‖ DH3 ‖ DH4`, zero salt, info `cm-people-v1`.
- AAD: from, to, id, both IKs and the frame header.
- The hello carries one signed prekey and 60 one-time prekeys for that contact, signed with Ed25519 and sealed with the static key. Restock below 20.
- The one-time private key is deleted in the transaction that stores the message.
- With no one-time key left, text falls back to the signed prekey (new every 7 days, deleted after 30). Secrets wait instead.
- Known ids are checked before opening, which stops replays.

**Control frames** (receipts, file progress, delete) use the static key and hold ids and states only.

**Protects:** old messages if the identity key leaks later; content from the relay.
**Does not protect:** a device that is compromised now, or messages in `chat.db`, which is plain text on disk (FileVault's job).
**The relay operator sees:** device ids and names, who writes to whom, when, size and count. Never text, file names or keys.

## 3. Files
**Without a relay change** (`feedback-server/src/peers.config.ts:50-77`):

| Limit | Meaning here |
|---|---|
| 64 KiB per message | Raw chunks of 48,000 bytes; 10 MiB = 219 chunks |
| 300 messages/hour | Chunks stop at 240, leaving 60 for text and managers: **about 11 MB/hour** |
| 2,000/day | Chunks stop at 1,600: about 77 MB/day |
| 200 queued per pair, 16 MiB per sender | At most 40 chunks unconfirmed (about 2.6 MB), then wait for the receiver |

- **Key:** a random AES key per file travels in the message. Each chunk is sealed with it.
- **Resume:** the receiver reports missing chunks every 20. Both sides keep that state on disk. Text always goes before chunks.
- **Offline receiver:** the first 40 chunks wait at the relay, the rest here: "Continues when Nabila is online."
- **Pictures:** redrawn in the browser to 2048 px JPEG, which also drops the location. PNGs under 1 MB stay as they are. "File" sends the original. A small preview travels inside the message.
- **Types:** any type up to 10 MB. Only PNG, JPEG, GIF and WebP are previewed, checked by content. The rest is download only (`attachment`, `nosniff`, sandbox CSP). Names live in the database; on disk a file is only its id.
- **Programs and scripts:** "This file can run programs. Open it only if you expected it from Nabila."
- **Space:** refuse new files below 1 GB free (`src/nodes/nodes.disk.ts:4`).

**With a relay change** (owner's deploy): an encrypted upload route would end the hourly limit and deliver big files while the receiver is offline. Not needed now.

## 4. Delivery
- **Marks:** clock = waiting, one tick = at the relay, two = on their device, two coloured = read. Each has a text label.
- **Receipts:** batched for 3 s and added to the next message when possible. The read switch works both ways: off also hides theirs.
- **Typing sign: no.** Each signal would use the 300/hour allowance.
- **Sending:** the page stores the message and the host sends within 1 s, in order. The sealed envelope is kept until the relay accepts it, so a retry is identical. No delivery after 1 h while they are online: seal again, at most 3 times.
- **Delete for both:** "Deleted here. Nabila's copy goes when their claude-manager gets this. They may have read or saved it." No editing.
- **Notices:** badge, card, sound and system notification, using the existing quiet hours, sleep mode and "message" sound. The OS notice says only "New chat message". Never Telegram.
- **Several devices:** a chat belongs to one linked computer; your phone's browser shows the same chat. Nabila's second computer is a second chat. A local nickname helps, since contacts carry device names.
- **Blocking:** the existing device block. The sender sees one tick and is not told.

## 5. UI
One hook, `usePeopleChat()`, feeds both places. Use theme colours and the `MessagesSquare` icon.
- **Header button:** "Chat: 3 unread" or "Chat: nothing new", with Alt+Shift+C. On phones it sits in the Panels menu.
- **Float panel:** `FloatPanel` with `bare`; list, then chat with a back arrow.
- **Full page:** Inbox, new filter "Chat", `#/inbox?show=chat&c=p:<device>`.
- **Chat:** bubbles left and right, "Today" / "Yesterday" / date, reply quote, "3 new messages" line. Hover or long press: Reply, Copy, Download, Delete. Copy is how the owner forwards a message to a manager.
- **Box:** "Message Nabila". Enter sends. Attach: "Picture", "File", "Screenshot" (`ScreenshotButton`). Paste and drop show a preview with a caption field.

| Moment | Words |
|---|---|
| First line in a chat | "Only you and Nabila. Your managers don't see this." |
| No contacts | "Connect someone first" / "Send them a code. Once they join, you can chat here." / "Invite someone" (`INVITE_HREF`), "I have a code" |
| No hello yet | "Waiting for Nabila's computer. Your message goes out when it is online." |
| Too big | "This file is 14 MB. The limit is 10 MB." |
| Hourly limit | "Sent 11 MB this hour. The rest continues at 15:20." |
| Failed | "Not sent. Try again" |
| Unlinked | "You are no longer connected to Nabila. Old messages stay here." |

## 6. Secrets (stage 2)
- **Send:** attach menu, "Secret". Fields: "What is it?", the value (hidden), "Gone after: 1 hour / 24 hours / 7 days". It is sealed at once and the sender keeps no value. The other side must announce `secret` in `caps`.
- **Arrive:** the value goes straight into the receiver's vault under a temporary `chat-secret-<id>` name that `secret exec` and `get` refuse. It never enters `chat.db`.
- **Receiver sees:** "Secret from Nabila: Database password", then **Show once** or **Save to my secrets**.
  - Show once: visible for 60 s, then deleted.
  - Save: asks for a name, never overwrites silently. "Saved. Managers here can use it by name, but not see it."
- **Sender sees:** "Not opened yet", "Opened 14:05, gone on both sides", "Saved to Nabila's secrets" or "Expired".
- **Phone over plain http:** no reveal. "Open this on your computer."
- **Hint:** `redactSecrets(text) !== text` (`src/policy/secret.redact.ts:77`, no imports) runs in the page: "This looks like a password or key. Send as a secret instead?"
- **Still leaks:** screenshots, clipboard history, a paste into another chat, backups of the vault. An offline device deletes only when it next runs.

## 7. Privacy, export, retention
- **Privacy mode:** routes answer 403, the badge hides: "Chat is hidden in privacy mode."
- **Keep:** until deleted (default), or 90 or 7 days per chat. Applies to this computer only.
- **Delete chat:** messages and files here; Nabila keeps hers.
- **Export:** text file by download, with "Anyone who opens this file can read the chat."
- **Backup:** none of ours. Time Machine copies contain the chat.

## 8. Data and routes
```ts
// wire: Envelope { v: 2, id, from, to, n, ct }; ct = base64(frame ‖ header ‖ AES-GCM)
// frame 0 control (static key) | 1 content (X3DH: EK 32, spk 4, opk 4) | 2 chunk (file 16, index 4)
type Control = { t: "hello"; caps: string[]; spk: Pre; opks: Pre[]; sig: string }
  | { t: "rcpt"; items: { id: string; s: "delivered" | "read" }[] }
  | { t: "have"; file: string; missing: [number, number][] } | { t: "delete" | "cancel"; id: string };
type Content = { t: "msg"; text: string; re?: string; file?: FileHead };
interface FileHead { id: string; name: string; size: number; sha256: string; key: string; chunks: number; thumb?: string }
```
- **Limits:** text 8,000 characters, preview 12 KB, content 48,000 bytes sealed. An unknown `t` shows "Update claude-manager to open this message."
- **Tables** (`CREATE TABLE IF NOT EXISTS`, no migration): `chats`, `messages` (unique device + mine + id; deleted rows stay empty as replay marks), `files`, `out`, `own_prekeys`, `peer_prekeys`, `hello`, `sent`, `meta`.
- **Routes** under `/api/people-chat`; each write gets an `EXEMPT` entry in `ops.catalog.ts`: "owner only, dashboard only: private messages between people; the route refuses agent callers".
  - `GET /`, `GET /:device`, `GET /files/:id`
  - `POST /files` (raw, 10 MiB), `POST /:device/send`, `POST /:device/read`
  - `PATCH /:device` (nickname, mute, keep), `PATCH /settings` (receipts)
  - `DELETE /:device`, `DELETE /:device/messages/:id`
  - Stage 2: `POST /:device/secret`, `POST /secrets/:id/(reveal|save)`

## 9. Tasks
No file has two owners. Run each new test with `bun test <file>`, then `bunx tsc --noEmit`.

**Wave 0**
- **T0:** new `src/people/people.types.ts`: everything in section 8 plus the API answers.

**Wave 1, parallel**
- **A Crypto:** new `src/people/people.crypto.ts`; reuse `b64`, `sign`, `verify` from `peers.crypto.ts`.
  - `test/people.crypto.test.ts`: fixed vector, changed header, wrong sender, reused one-time key, all-zero public key refused, and `open()` of 3.30 refuses `v: 2`.
- **B Store:** new `src/people/people.{db,store,files,prune}.ts`.
  - `test/people.store.test.ts`: file modes, replay, chunks out of order, resume, wrong hash, keep days.
- **C Protection:** `src/policy/{policy.vault,policy.telegram}.ts`, `src/secrets/secrets.names.ts` (add the new modules to `SECRET_CODE_NAMES`), `src/commands/browser.command.guard.ts`, `src/web/lib/{drive.guard,drive.target}.ts`.
  - `test/policy.people.test.ts`, modelled on `policy.recordings.test.ts`: denied at every protection level; snapshot holds no chat text.
- **D UI parts:** new `src/web/lib/people.{client,use,picture}.ts`, `src/web/components/people.{list,thread,composer,file}.tsx`.
  - `test/web.people.test.tsx`: wording, ticks, day marks, names as plain text.

**Wave 2, parallel**
- **E Transport:** new `src/people/people.{send,receive,host}.ts`; edit `src/peers/{peers.inbox,peers.host,peers.chat.types}.ts`.
  - `test/people.flow.test.ts`, two devices on `startRelay()` (`test/peers.link.helpers.ts:30`): hello, text, receipts, 10 MB with a restart midway, offline, block, hourly stop. After each, `peers.db` has no new `messages` or `work` row.
- **F API:** new `src/server/people.api.ts`; edit `src/server/api.routes.ts`, `src/control/ops.catalog.ts`.
  - `test/people.api.test.ts`: agent refused, phone allowed, privacy 403, file headers. Also `test/control.parity.test.ts`.

**Wave 3, parallel**
- **G Notices:** new `src/host/people.notice.ts`; edit `src/host/{host.event.types,host.dispatch,host.wiring}.ts`, `src/server/managers.hub.ts`.
  - `test/people.notice.test.ts`: quiet hours, sleep, mute, no content in the frame.
- **H Placement:** new `src/web/components/people.{float,notice}.tsx`; edit `workspace.floats.tsx`, `inbox.list.tsx`, `src/web/lib/{workspace.floats,workspace.floats.use,inbox.view,inbox.conversations,peer.system}.ts`, `src/web/pages/inbox.page.tsx`, `src/web/app.tsx`.
  - Extend `test/web.header.icons.test.tsx`.
- **I Docs:** `docs/{dashboard,policy,managers}.md`, `src/features/features.registry.ts`.

**Stage 2, after stage 1 is used on real devices**
- **S1:** new `src/people/people.secret.ts`; edit `people.{types,receive,send}.ts`, `src/secrets/secrets.names.ts`, `src/commands/secret.command.ts`, `src/policy/policy.telegram.ts` (refuse the `chat-secret-` prefix).
- **S2, after S1:** `src/server/people.api.ts`, `ops.catalog.ts`, new `people.secret.tsx`, `people.composer.tsx`.
- **Test:** the value is absent from `chat.db`, logs, events and every answer except one reveal.

## 10. Risks and rollback
- **Shared allowance:** files and manager messages use the same 300/hour. The 240 stop protects managers; on a 429 the pump waits 5 min.
- **Restored backup:** used keys may be offered again. The receiver cannot open them, and the re-seal rule recovers.
- **Protecting `peers/`:** an agent that reads that folder directly will now be asked. Mention it in the release notes.
- **Rollback:** revert the `peers.inbox.ts` branch and the pump. Unknown envelopes are dropped again, and `people-chat/` can stay.

**Only two real devices can prove:** speed through the real relay and its proxy, sleep and wake mid-file, an old version on the other side, phone paste and camera pictures, sound and system notices, keychain prompts on Save.


## As built (transport and storage)
Where this differs from the sections above, this is what the code does.
- **Hello:** also carries `at` (only grows; over a day ahead of the receiver's clock it is refused, and that time stays refused) and `ack`, the last hello taken from the other side. `ack: 0` makes the other side send its keys again: the same unused ones, first after 60 s, then 4 times longer each time, 5 a day.
- **Keys:** private keys go 30 days after a hello last offered them. Without a hello for 16 days a message waits. A new message without a one-time key makes us offer 60 new ones, 3 times a day at most, so lost messages alone don't end the one-time keys.
- **What a hostile relay can still do:** it can recognise a hello by its size and hold every one back. Once the 60 one-time keys it knows of are used, messages go out with the signed prekey only, for up to 16 days; then they wait. Nobody can read them because of that, but whoever later steals the receiver's identity key and that prekey (kept up to about 37 days) can open those recorded messages. The page does not show it. The sender keeps `weak` with each such message, and stage 2 must not send a secret that way.
- **Content:** holds the sender's time and a number per chat. The relay's time is never used. Keep days count from the arrival here, and an unread message is never deleted by them.
- **Known ids** are still opened: a copy sealed again uses up its one-time key, but stores nothing.
- **Padding:** content and control frames go in steps of 256 bytes. **The relay operator also sees** a file's random id and each chunk's number, so roughly how big a file is.
- **`have`** carries a growing `at`; a chunk the receiver lost is sent again. Free disk is checked for every chunk.
- **Dead files:** a chunk of a cancelled file is answered with `cancel`, at most once an hour; one of a file whose message never came, after 3.5 hours. Without any progress a sender offers the chunks again five times, an hour apart; then the message says "Not sent. Try again".
- **Allowance:** chunks stop at 240 an hour and 1,600 a day, everything of this chat at 280 and 1,900; the rest is the managers'. A request that never reached the relay does not count, one without an answer does.
- **Clocks:** sent counts and pauses noted by a clock that was ahead are ignored. Old messages and keys are deleted only right after the inbox was read, because the relay refuses a wrong clock.
- **Older database:** `chat.db` carries a layout number. An older one with messages is moved aside with its files (`chat.db.old-…`, `files.old-…`). It goes, whole, with the next chat the owner deletes, or after 7 days: no page shows it, and what is "deleted" must not stay on the disk.
- **Delete here** or **for both** (own messages). Here only: a file on its way still reaches them whole, then its bytes go here; a message that never left is not sent.
- **On disk:** `chat.db` has no WAL, zeroes deleted rows and is rewritten once a day. Until then about 1 in 500 deleted one-time keys can still be readable in the file. SSD spare blocks, snapshots and Time Machine copies can hold old content for longer.
- **Not solved:** a delete is not confirmed, so a relay that drops it does so unseen. After a restored backup, messages from before can arrive as new.

## Decisions (2026-12-22)
- Owner: person to person between connected users, not a WhatsApp replacement; used like WhatsApp; a Chat button in the top row beside Notes, Reminders and Jobs.
- Manager: agents' own browsers may not open the owner's dashboard port any more; they test a copy on another port with a temporary HOME.
- Manager: messages are kept until deleted, with 90 or 7 days as a choice per chat.
- Manager: about 11 MB of files an hour is enough for now; no relay change.
- Manager: no WhatsApp name, logo, green or wallpaper.
- Manager: order T0 with A and B by one worker, C beside it, D once T0 is on main, then waves 2 and 3; stage 2 (secrets) after stage 1 works between two real devices.
