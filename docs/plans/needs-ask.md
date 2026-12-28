# Ask a manager about an item that waits on the owner (T-1192)

The owner's words: "pada menunggu anda tambahkan fitur untuk bisa mention ke manager atau tanya kemanager jadi ketika aku kurang jelas bisa aku tanyakan langsung".

## Since T-2106: the question is asked in the chat box

The owner, 2026-12-28, about the box in the row: "pindahkan ke chat box agar lebih leluasa tidak berhimpitan di ruang sempit itu" (move it to the chat box so it is roomy, not squeezed into that narrow space).

- **Ask / Tanya** opens nothing in the row any more. It opens the item's chat if another one is open, puts "About: <title>" above the message box and the cursor in it. This is the topic line every other Ask uses.
- Above the box stand the same three one-click questions and, when there are other chats, a small "Another chat" menu that takes the topic along.
- What he sends is his own message in that chat, with the line that names the item. The answer comes in the chat. The item stays open.
- A chat that stands still for the item (`approval`, `crash`, `budget`) answers in the side question panel above the box, as before with the item's title and detail put before his words. The same goes for a question about another item of that chat, because a message would only wait there too; with the switch on "Do it" his typed words stay an ordinary message.
- The side answer names its topic above the question and offers **Ask more / Tanya lagi**: the item goes back to the box, and the next question carries the last question and its answer (cut to 600 characters), so "why?" is understood. A side question is words only: marks of attached pictures are left out, the pictures stay in the box, and a box with nothing but marks cannot be sent.
- That lasts only while the item still waits. Once it is settled, his words are an ordinary message with the topic line. An item that becomes the topic also sets the "Ask | Do it" switch to Ask; he can set it back to Do it for this topic, and without the topic it stands on Do it again.
- Questions and answers already kept on an item stay readable in its row. The route `POST /api/needs/ask` stays for them and for a chat that has no side question.

The sections below describe the first version; where they differ on **where** he asks and reads, this part counts.

## What he gets

Every row of "Waiting for you" / "Menunggu Anda" has an **Ask / Tanya** button. It opens a small box in the row:

- One-click questions first, so he need not type: "Explain simply" / "Jelaskan dengan sederhana", "What do you advise?" / "Apa saran Anda?", "What if I wait?" / "Kalau saya tunda?". Below them a field for his own words.
- Who answers is named on the box ("To parrot" / "Ke parrot"): the manager the item came from. A click on the name, or `@` as the first character in the field, lists the other chats, the item's project first.
- The answer appears **in the row**, under his question. He never has to look for it in a chat; the name links to that chat.
- The item stays open. A question is never its answer, an order or a permission.

He has nothing to set up, choose or remember.

## Who answers

| The item's chat | How |
|---|---|
| can take a message (idle, working, asleep) | a real turn in that chat: `needs.ask` |
| stands still for this very item (`approval`), or stopped by an error or the budget (`crash`, `budget`) | the side question that exists (`askAside`), with the item's title and detail put before his words. The row says "Read from the chat; the manager waits for your answer". Kept in the page only |
| none (`friend`, an owner's own browser, a job without a chat) | the open chat, else the newest chat of the project, else no Ask button |
| he picked another chat | `needs.ask` with `to` |

## Contract (both sides add exactly this text to `src/needs/needs.types.ts`)

After `NeedItem.canSnooze`:

```ts
  /** What he asked about it, oldest first, the last few. Absent when nothing, and from a host older than the page. */
  asks?: NeedAsk[];
```

Before `export interface NeedsView`:

```ts
/** `sent` = the manager has it or gets it after its current step. */
export type NeedAskState = "sent" | "answered" | "failed";
/** A question of the owner about an item; never an answer to it. Times are epoch milliseconds. */
export interface NeedAsk {
  id: number;
  /** The item's key. */
  key: string;
  /** Who answers. */
  managerId: string;
  text: string;
  at: number;
  state: NeedAskState;
  answer: string | null;
  /** Why it failed, in plain words. */
  why: string | null;
}
```

In `NeedsVerbs` after `needs.snooze`, and `"needs.ask"` in `NEEDS_VERBS` after `"needs.snooze"`:

```ts
  /** Asks the item's manager, or the chat `to`, about it. The answer comes with `needs.list`. */
  "needs.ask": { args: { key: string; text: string; to?: string; by: string }; result: { ask: NeedAsk } };
```

HTTP: `POST /api/needs/ask { key, text, to? }` → `{ ask }`; owner's page and paired devices only, like its siblings. 404 the item is gone, 409 one is still being answered for this item or no chat can take it, 400 for text not 1-1000 characters.

## Host rules

- New table in tasks.db, new file `src/needs/needs.ask.host.ts`. Rows go with their item (swept when the key is gone for a day).
- The turn goes in with `reg.send(…, "app", …)` like `answerTurn`, so nothing is filed as a request and no order is read from it. Text: app mark, the item's title (and the asking chat's name when another one answers), his words, then: answer in his language and plain words, at most 8 short sentences, what it is, why it waits on him and what you advise; your closing text is shown to him beside the item; it is a question only: no answer to the item, no order, no permission; leave the item open.
- The answer is `turnReply` of the turn with that uuid, secrets masked, at most 4000 characters. After a host restart it is read from the transcript. An interrupted or failed turn, or a removed chat: `failed` with why. No answer after 2 hours: `failed`.
- That turn's reply files no new question from its prose (`fileProse`), or the item would appear twice.
- A chat he stopped himself is not woken by a one-click guess: he pressed Ask, so it may wake, as an answer given after the stop may (`afterStop`).
- A change tells the page through the event that exists (`onChanged`).
