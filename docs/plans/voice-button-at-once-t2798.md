# The read-aloud button is there at once (T-2798)

His words (2 Jan 2027): "disamping itu harusnya ada icon membacakan namun terkadang telat munculnya kadang lama baru muncul". His picture shows the microphone, the conversation, the lit ear, and an empty place where the speaker should be.

## Cause

`useVoiceReplies` (`src/web/lib/voice.replies.ts`) forgets everything when the page opens **and at every change of chat**, then asks `GET /api/voice/replies`. `VoiceToggles` draws the speaker only once that answer is there. Until then an invisible box holds its room: the gap in his picture.

So whether the button exists hangs on one answer that goes page → dashboard → host and back:

- it stands in line behind about 100 other requests when a page opens (HTTP/1.1, six at a time);
- it waits while the host is busy (the host log has pauses of 5 to 9 s) or restarts;
- one failed answer hides the button until he changes chats, because nobody asks again.

Measured in a trial copy, before:

| Case | Button |
| --- | --- |
| answer held for 8 s, other chat | gone after 64 ms, back after 8.3 s |
| same, back to the first chat | gone after 41 ms, back after 8.2 s |
| answer fails once | gone, and does not come back |

The answer holds the state of **all** chats, and the live frames go to every tab. A change of chat never needed to forget anything.

## Design

The button does not depend on the answer. The answer only corrects what the button shows.

1. **One store for the page** (`src/web/lib/voice.replies.store.ts`, no requests in it): which chats are read aloud, whether voice works, whether the host knows voice replies at all. Every read, every switch and every live frame of any chat feeds it. All users of the hook read from it, so a change of chat shows the right button in the same paint.
2. **Remembered in the browser** (`cm.voice.replies`), so the first paint after opening or reloading is right as well. Nothing remembered: drawn as off.
3. **Shown = what he asked for last, else what the host said last.** A switch under way wins over older answers; when it fails, the wish is dropped and the button shows the host's word again, with one plain sentence.
4. **An older answer never wins over something newer**: each read has a number, each change of a chat too.
5. **It repairs itself**: a failed read, a stopped host or a read without an answer for 10 s is asked again after 1, 2, 4, 8, then every 15 s, and at once when the live connection is back (frames may have been missed meanwhile).
6. **Hidden only when it can do nothing**: no manager, read-only page, or a host too old to know voice replies.

No dimming, no spinner: for him the button is simply there. Screen readers get `aria-busy` until the first answer.

Rejected: asking earlier or faster (still late when the host is busy), a spinner in the gap (still no button to press), a longer cache in the dashboard server (does not help when the host restarts, and the page still forgets).

## Check

The same trial again: held answer, failed answer, change of chat, reload, phone width; a press while the answer is still held must switch.
