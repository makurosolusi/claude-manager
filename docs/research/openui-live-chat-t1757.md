# What OpenUI teaches us about a live chat (T-1757)

Read on 2026-12-26 from https://github.com/thesysdev/openui (MIT; README, docs and blog sources in the repo). Not installed, no code copied.
The numbers below are the vendor's own benchmarks; we did not repeat them.

## How it works
1. The app defines a set of components (name, allowed properties, what it looks like).
2. The model gets a short description of that set and answers with components from it instead of only text.
3. The app draws only what is in the set, while the answer is still coming in.
4. A click does one of two things: it changes the card on the spot without the model (filter, sort, refresh, tab), or it goes on with the conversation and sends the choice and the form values as his next message.

## Concepts worth taking
- **A closed set of components.** The look stays ours and nothing foreign can be drawn. Their report calls the simplest form "static": the model picks a component and fills it in, like a tool call.
- **Two kinds of click**, kept apart. Local clicks cost no tokens.
- **Live versus frozen.** Live content fetches fresh data; a report stays as it was.
- **Preview in the chat, full view beside it.**
- **Half-filled forms survive** leaving the page and reloading.
- **A broken part drops out alone**; the rest of the answer stays.
- **An empty chat is not blank**: it starts from what needs attention.
- **The same card on Telegram** and other chat apps, with native buttons that update in place.

## Not taking
- **Their language, or any model-written layout.** Their benchmark has 92.9% of tasks complete (99.5% for the best pair), so a user would meet broken cards. It also puts the whole component description in every prompt.
- **Their packages and hosted repair service.** We have our own design system, and chats must not leave the machine.
- **Buttons under every answer.** A button only where there is a real next step.

## What we already have
Approval and question cards with options, the next-step line, the plan card, the closing card, helper cards, and the proof card (T-1737, in work). The proof card already uses the pattern we want: a typed tool call, drawn by a fixed component.
Gaps: each is a one-off, an old message never changes, a report cannot be answered in place, and choices cannot show pictures.

## Principle for us: point, don't repeat
The manager names a thing (`task 1741`), and the card reads its state from the app. The card costs a few tokens, is never out of date, and cannot claim something the app does not know.

## Proposed order
1. **Live work card.** One card per request in the chat: state, who works on what, since when, result picture. It changes in place; no new message for each step.
2. **Answer in the report.** Per result: Good, Not right yet (with a mark on the picture), Later. Uses the existing request states and undo.
3. **Choices with pictures.** Two or three designs side by side, one click picks; the card folds to "You chose B". Also short checklists.
4. **Lists and numbers he can work with.** Filter, sort and open in place; a small usage chart.
5. **Full view beside the chat** from any card, on a phone as a full page.
6. **The same cards on Telegram**, after 1 to 3 have proved themselves.

## Rules
- One tool with a few typed kinds, not one tool per card; measure what it adds to the prompt, keep it under about 300 tokens.
- An unknown or broken card falls back to its plain text.
- A click that sends a message shows the words as his message. A click is never an order to push, release, pay or delete; those keep their own confirmation.
- Text from a card is data. Only tools of the app can fill it, no HTML from the model.
- Each card says in words what it shows, so screen readers, search and Telegram keep working.
