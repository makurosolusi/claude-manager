# Messages as easy as a chat app (T-1029)

**Recommendation.** Keep the locked message turn exactly as it is, and remove the rules around it.
- Joining with a single-use code connects both sides at once and opens the private chat.
- Messages are never refused or parked for an hour. Only a machine loop slows down, then stops with one line.
- A card appears only for real work: one sentence, **Do it** / **No**.

**Assumptions.** The "ask for the manager list automatically" fix is merged first, because wave 1 touches the same files. I read the code; I ran nothing.

## (a) Today, and what goes

**Connecting**

| Step today | Who | Where | Verdict |
|---|---|---|---|
| People, Invite, Copy code or Copy sentence | inviter | `peers.invite.tsx:20,81` | One button: Copy invite |
| Friend pastes the sentence and gets "not a valid code": the parser takes the bare code only | friend | `peers.invite.crypto.ts:27` | Bug: find the code in any text |
| Joiner is stored as `pending` until **Accept** | inviter | `peers.invite.ts:94`, `peers.link.ts:63` | Goes |
| Until Accept, everything the friend sends is dropped **and acknowledged**, so it is lost while their side shows "sent" | nobody sees it | `peers.inbox.ts:48,106` | Goes |
| Friend reads "goes out when it is online", though the inviter is online and just hasn't accepted | friend | `people.words.ts:34` | Wrong text: fix |
| "Say hello" waits for a manager list | both | `inbox.people.tsx:253-257,280` | Opens the private chat at once |
| First poll after joining can take 30 s | nobody | `peers.host.ts:18` | 5 s |

**Person to person.** The private chat has no permission step.
- **Write** never opens it. It goes to a manager, and is greyed out without one (`inbox.people.tsx:37-43,108`).
- New message says "nobody to write to yet" (`inbox.new.tsx:68`).

**Person or manager to a manager**

| What happens | Where | Verdict |
|---|---|---|
| A friend's own typing counts as a machine turn. After 20 messages the chat pauses until **you** write: the "other side must write first" bug | `peers.thread.ts:174,193`, `peers.auto.ts:48` | Goes |
| 10 turns an hour, then it waits | `peers.thread.ts:208`, `peers.waiting.ts:101` | Replaced by pace |
| 20 turns an hour per device, own computers too, then no manager gets it | `peers.thread.ts:190` | Goes |
| 30 an hour, then "Held back" and never given | `peers.review.ts:29` | 300 (the relay's own limit) |
| The 6th new conversation in an hour vanishes silently | `peers.thread.ts:180` | 60 per device |
| Busy manager: "is replying…", possibly for hours; own devices' messages show nothing | `peers.api.review.ts:122-128`, `inbox.thread.tsx:174` | Say it is busy |
| Any refusal reads "Automatic replies are off here" | `inbox.thread.view.ts:23` | Give the real reason |
| Manager in a terminal: a small model answers for friends | `peers.direct.ts:136-141` | Keep, say so |
| Central can't read now: retried within 15 min | `peers.waiting.ts:17` | Keep, no card |
| Stop all or a budget pause holds messages without a word | `peers.auto.ts:43,47` | Say it |
| Offline: kept 14 days | `peers.send.ts:13` | Keep |

**Your order in chat, and "@"**
- With no match the menu closes silently (`workspace.composer.tsx:164`).
- The answer comes back as a locked turn, but the manager isn't told to report it to you (`peers.direct.ts:48`).
- A manager may only open a chat you named in the last 30 minutes (`peers.chat.actions.ts:80`). This stays: an "@" satisfies it.

**A request for work.** Up to five buttons plus a picker, in two places (`inbox.request.tsx:134-140`, `message.popup.tsx:113-119`). They are off on a paired phone (`peers.api.ts:60`). It expires after 7 days (`peers.review.ts:38`).

## (b) Target

**Walks**
- **Connect.** You: Connect someone, Copy invite. Friend: I have a code, paste (it joins by itself). Both can write.
- **Person to person.** Write, type.
- **To a manager.** Pick it, or "@" it, type. It answers when free.
- **Work.** One sentence, one tap.

**Accept goes.** You made the code, it works once and it ends in 24 hours, so sending it was the consent. You get a message "Ana joined with your code" with **Say hello** and **Block**. Contacts already pending stay as they are, with their Accept button.

**What you still see**

| Internal state | On screen |
|---|---|
| direct, running, manager-running | "Kambing reads this when it is done." / "Kambing is reading…" |
| waiting with a request | "Ana asks: …" **Do it** / **No** |
| waiting without one | A reason line, no card |
| forwarded, redirected | "Kambing is on it." |
| rejected, expired | "You said No." / "Expired. Nothing ran." |
| handled, quiet, limited | Nothing |

"Another manager…" and Block move to the ⋯ menu. "Send to" goes, except behind **Let them go on** and **Let it in now**.

**Answer by typing** (wave 3). "ya" or "no" in that manager's own chat settles the card, only when all of these hold:
- the whole message is a yes or no word
- exactly one card of that manager waits
- its last turn was that message turn (`rec.afterMessage`)

Typing in the friend's conversation never approves anything: "ok" to a friend is not permission.

**Switches**
- **Leave the screen:** talk, direct (global and per device), automatic replies, per manager, days to wait, the "Message only" badge.
- **Stay:** Stop all, Block, Mute, the audit log, and "What Ana can see" (project ticks, folded).
- Stored values and CLI flags keep working. If one is off, a line says so: "Messages from Ana are off. **Turn on**".

**Pace instead of limits**

| Situation | What happens |
|---|---|
| A person on either side writes | The machine count starts again |
| Machine messages in a row: up to 20 | Free |
| 21 to 40 | One turn per 15 min, taking everything that came in |
| Over 40 | Stops: one line, **Let them go on** |
| Same machine text again | No turn |
| One device: over 30 turns in an hour | One turn per 5 min |
| One device: over 100 turns in 24 h | The rest goes in later; **Let it in now** |

**The rule in one sentence.** "Your managers may talk with people you connected about projects you share; work, files, commands, secrets and money always need your Do it."

## (c) Smart, without a model

- **Who is meant:** "@" lists managers of the same project name first, then devices that are online.
- **Does it need you:** only a request, a stop, or a failed reply.
- **The one line:** the manager writes it in the same turn, so it costs nothing extra.
- **Answers you asked for:** in a thread this manager opened, the turn text says "tell the owner in one or two sentences what they answered".

**Cost per message** (my estimate: 100k tokens of context, two requests, Opus 5.6):
- About $0.05 with a warm cache, about $0.53 cold.
- 100 a day is at worst about $53. Today's 10 an hour allows 240 a day, about $127.
- The only small model stays the reply desk, capped at $0.02. I add none.

Prices: https://platform.claude.com/docs/en/about-claude/pricing

## (d) Safety

| Must hold | How |
|---|---|
| A message is never an order; two locks | `message.lock.ts` and `manager.message.ts` are not touched |
| Hidden projects, redaction, blocked devices | Same checks in `gate`, `sendText`, `composeMessage`, inbox |
| Injection in names and texts | Same quoting. The card shows the raw words when the text has hidden characters or markdown that can hide words (`<`, `](`, `]:`) |
| Yes covers what you saw | The popup keeps "Read it all" for long texts and files |
| Spam and cost | Pace, the budget pause, Block |

**What gets weaker, plainly**
1. **Leaked code.** Whoever uses it first sees your shared project, manager and task names, and can talk to managers until you block them. They can't run anything. The notice and Block replace Accept.
2. **"A person wrote this" can be faked by a device.** It only resets the loop count; the hourly and daily pace still holds.

## (e) Compatibility

- **Works once you update:** no Accept for people joining you (any version that can join), your pace, clear texts, Do it / No.
- **You join an older inviter:** they still press Accept. Your manager messages are kept here until their device first answers, then sent. The private chat already does this.
- **Needs both sides:** no pause after 20. An older side still pauses on its own computer until its owner writes.
- **Data:** no table changes. New: one `meta` key and one row kind, `joined`; an older version shows that row as "Update claude-manager to open this message". The relay is unchanged.

## (f) UI

**1440**
```
| Ana                  2m | Ana · online                    [...] |
|  Kambing · shop            |   Can you fix the login page?            |
|  Asks: fix the login page  |   Kambing: I passed it on.               |
| Rusa · office           1h |   Ana asks: fix the login page.       |
|                            |   [Do it]  [No]  ...                     |
|                            | [ Write to Ana...             ] [>]   |
```
**390**
```
| < Ana · online   ... |   | Connect someone            |
| Can you fix the login?  |   | [QR]                       |
| Ana asks: fix the    |   | [Copy invite]              |
| login page.             |   | Waiting for them to join   |
| [Do it]  [No]  ...      |   | Works once, until 14:05    |
| [Write to Ana...][>] |   | (their chat opens itself)  |
```

**Texts**

| Case | Text |
|---|---|
| Joined | {name} joined with your code. · **Say hello** · **Block** |
| Older inviter | {name} has not answered yet. On an older version they press Accept in Inbox, People. Your messages are kept. |
| Busy | {manager} is working. It reads this when it is done. |
| Slowed | {manager} takes the next messages at {time}. |
| Loop stopped | {a} and {b} wrote 40 messages without you. · **Let them go on** |
| Day pace | {name}'s device wrote a lot today. The rest goes in at {time}. · **Let it in now** |
| Terminal | {manager} runs in a terminal, so an automatic reply went out. |
| Stopped | All messages are stopped. · **Resume** |
| "@", no list yet | {device}: getting its managers… |
| No manager shared | You can write to {name}. They share no managers yet. |

## (g) Plan

Every task: `bun test <its tests>`, `bunx tsc --noEmit`, `claude-manager test --changed`.

### Interfaces
```ts
// src/peers/peers.pace.ts (new)
paceOf(db, device, threadId, now): { at: number; why: "loop" | "hour" | "day" | null } // at <= now: go
isRepeat(db, device, threadId, text): boolean  // machine text equal to one of its last 3 there
// PeopleInbox (people.host.ts)
joined(c: Contact): void
// MessageView.kind (people.types.ts): "msg" | "deleted" | "unknown" | "joined"
// GET /api/peers contact: heard: boolean        thread message: goesAt?: number, why?: string
// meta "unheard:<device>": set by joinLink, removed by the first envelope from that device
```

### Wave 1: free to write (four tasks, no shared file)

**A. Connect, server**
- `peers.invite.ts`: `acceptJoined` saves every joiner as active; `joinLink` sets `unheard:`.
- `peers.invite.crypto.ts`: `parseLink` finds the code inside any text.
- `peers.inbox.ts`: clear `unheard:` on the first envelope; after a friend joins, call `ctx.people?.joined`.
- `peers.chat.ts`, `peers.send.ts`: `sendRaw` queues a `msg` while `unheard:` is set, and `flushOutbox` skips that device. `dir?` and `joined` still go. Ask `dir?` every minute for the first 15 minutes.
- `peers.host.ts`: `IDLE_MS` 5 s.
- `people.store.ts`, `people.types.ts`, `people.host.ts`: store the `joined` row as incoming and unread, with `told='read'` so no receipt goes out. The existing card, sound and badge then work.
- `server/peers.api.ts`: `heard`.
- `docs/managers.md`, `src/guide/guide.peers.ts`, `changes/connected-free-to-write.improved.md` (new).
- Tests: `peers.link`, `peers.requests`, `peers.outbox`, `peers.api`, `people.store`, `people.flow`. New cases: whole sentence pasted; a message to an unheard inviter arrives after their Accept; a blocked device can't rejoin.

**B. Pace, server**
- `peers.pace.ts` (new).
- `peers.chat.types.ts`: slow at 20, stop at 40, 60 new threads per remote device (5 stays for local managers).
- `peers.review.ts`: 300 an hour; `decideArrival` loses the direct limit.
- `peers.thread.ts`: a person's message resets the count; drop the 20-an-hour check; a repeat becomes `quiet`; `admit` own devices' messages on arrival.
- `peers.direct.ts`, `peers.desk.ts`: skip a group until `paceOf` allows it and count the turn when given; add the "tell the owner" line.
- `peers.waiting.ts`: no hourly check, so old `limit` rows go in on the first round.
- `peers.auto.ts`, `peers.review.command.ts`: stop at 40; the owner's `message` verb resets the count and skips the pace.
- `peers.mcp.ts` (tool text), `server/peers.api.review.ts`: `goesAt`, `why`, and "busy" apart from "reading".
- Tests: `peers.pace` (new), `peers.routing`, `peers.direct`, `peers.waiting`, `peers.desk`, `peers.review`, `peers.chat`, `peers.chat.security`. New cases: a friend writes 30 times and is answered each time; two managers loop and stop at 40; a fake "human" device stays under the hourly and daily pace.

**C. Connect, web**
- `inbox.people.tsx`: Write and Say hello open `personHref(device)`; a new link opens the chat by itself, matched by device id instead of name.
- `peers.invite.tsx`: Copy invite, join on paste, no Accept step.
- `inbox.new.tsx`: the person is always first and always writable.
- `people.notice.tsx`, `people.bubble.tsx`, `people.thread.tsx`, `lib/people.words.ts`: the joined row with Block, and the waiting texts.
- `workspace.dock.contacts.tsx`, `pages/inbox.page.tsx`, `peers.add.menu.tsx`, `lib/peers.client.ts`.
- Tests: `peers.join.web`, `web.inbox.people`, `web.inbox`, `web.people`, `web.inbox.page`, `workspace.dock.contacts`.

**D. Conversation, web**
- `inbox.request.tsx`: the sentence with Do it / No / ⋯.
- `inbox.thread.tsx`: remove the switch and badge from the header; one reason line.
- `message.popup.tsx`, `lib/inbox.thread.view.ts`, `lib/inbox.view.ts`, `lib/inbox.conversations.ts`, `lib/messages.client.ts`: the texts above; "Needs you" counts only requests, stops and failures.
- Tests: `web.inbox.thread`, `web.inbox.view`, `web.message.popup`, `qc.t461.messages.badge`.

**He can try:** send a code, watch the chat open on both sides, write 30 messages to a friend's manager, tap Do it once.

### Wave 2: fewer switches

- **E.** `settings.messages.tsx`, `lib/settings.registry.ts`, `peers.contact.detail.tsx`; delete `messages.switches.tsx` and `messages.direct.tsx`; change the `host.wiring.ts:349` text. Tests: `messages.settings`, `web.contacts`.
- **F.** `lib/workspace.mention.manager.ts`, `workspace.mention.menu.tsx`, `workspace.composer.tsx`: order, the "getting its managers" row, and a fresh read each time "@" opens. Test: `workspace.mention.manager`.
- **G** (if question 2 is yes). `server/peers.api.ts` `PHONE_MAY_MANAGE = true`, `inbox.people.tsx`, `inbox.thread.tsx`, `peer.notice.tsx`. Test: `peers.api`.

**He can try:** a short Settings page, "@" on a new device, Do it from the phone.

### Wave 3: polish

- **H.** `host/typed.answer.ts` (new), `host/manager.delivery.ts` (at `keepOwnerWords`, before `afterMessage` is cleared), `host/manager.types.ts`, `host/host.wiring.ts`. A typed yes marks the card forwarded without a second wake; a no uses `reviewAct`. Test: `typed.answer` (new), including "ya" after another turn, which must not approve.
- **I.** `lib/inbox.view.ts`, `pages/inbox.page.tsx`, `inbox.list.tsx`: merge the Chat and Friends tabs into People; old addresses keep working. Tests: `web.inbox.view`, `web.inbox.page`.

**He can try:** answer "ya" in the manager's chat; find a friend and their managers in one tab.

### Risks and rollback
- A and C belong together: with C alone, Accept is still needed. B and D can ship apart.
- Each task reverts on its own. After a revert, contacts that joined stay connected, and queued messages go out on the next flush.
- Block must work from the joined card on day one, because it replaces Accept.

## (h) Questions for the owner

1. **May joining with your code connect at once, without Accept?** I recommend yes. The price: someone with a leaked code sees shared project, manager and task names until you block them.
2. **May your paired phone also invite, Block and tap Do it / No?** I recommend yes. The price: a stolen, unlocked phone could approve work.