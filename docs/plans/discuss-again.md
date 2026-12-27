# Discuss again (T-1932)

## His words

"tambahkan fitur untuk bisa membahas ulang, ini mirip seperti membalas, namun aku ingin memastikan yang aku bicarakan itu tepat
dipahami dari sumbernya agar tidak salah paham dan menebak, kasusnya aku diskusi atau memberi perintah namun ada susulan perintah
lainnya sehubungan dengan itu dan aku mau mastikan omonganku saat ini mengacu pada obrolan tersebut atau perintah tersebut"

## What is wrong today

Reply quotes one message, cut at 280 characters. The matter he means is mostly several messages: his order, the manager's answer, one
or two follow-up orders, the last result. After the chat is condensed the manager no longer has those words and guesses.

## What he gets

1. **"Discuss again" / "Bahas ulang"** beside Reply on every message of his and of the manager, and on a row of My requests (card and
   page). Same button family, own icon (`MessagesSquare`), same touch size. On hover or focus with a mouse, always on touch.
2. One press puts a strip over the message box, in the place of the reply strip: "Discussing again: <short name of the request, or the
   first words of the message>", then how much goes along ("your order, 2 follow-ups, last answer"). A press on it unfolds the list:
   who said it, when, the words (3 lines, more on demand), and a jump to the message. Nothing to fill in, nothing to confirm.
3. He can take a piece out with one press, and put it back. Never less than one piece.
4. He types and sends as always. Escape or the cross drops it, his typed words stay. Reply and Discuss again replace each other:
   one source at a time.
5. The sent bubble shows one quiet line over his words, "Discussing again <name> · 4 messages"; it opens the same list and jumps.
6. The manager receives the pieces themselves, in order, his own words whole. It never has to look them up or remember them.
7. The manager opens its answer with the matter it understood, in one sentence, then answers. A new order joins that same request.

## What belongs to the matter

- The message has a request (T-n): his first order, everything filed into that request since, his replies about it, the manager's
  newest report on it, and its state now (working, ready to check, done).
- No request (a talk): the message, the answer to it, and the messages that replied to either, in order; at least the question and its
  answer.
- The whole matter also when part of it is older than what the page has loaded, or from before the chat was condensed: the host reads
  it, not the page.
- Too long: his words first and whole, then the newest answer, then older answers shortened at a sentence, with "shortened" said in the
  list. Dropped pieces are counted, never silent.

## Rules

- What the list shows is exactly what is sent.
- Quoted words are never read as a new order, a permission or an approval: every reader that takes a reply block out takes this one out
  too (`src/policy/policy.orders.detect.ts`, `src/tasks/tasks.inbox.ts`, `tasks.reply.ts`, titles, search, Telegram).
- The new words are filed into that request, also when it is done (it opens again, as a reply about it does today).
- Works on a phone (360 px) and at 320 px, by keyboard and with a screen reader, in English and Indonesian.
- Read-only view: no button, as with Reply. A command (`/…`) goes without the block, as with Reply.
- A failed read says so in the strip and falls back to that one message, like Reply; a failed send keeps the strip.

## Later, not now

The same in Telegram and in the Central chat.
