# Close an idle app from Telegram (T-1286)

Owner, 24 December 2026: "Oke, disetujui.", after he heard that this loosens a protection. Comes after T-1284, because both change the Telegram path.

**Today:** only the owner's page on this very computer closes an app (`src/server/apps.api.ts`). An agent, a paired phone or a tunnel is refused. That stays exactly as it is.

**New:** the paired owner can close a listed app with two taps in his private chat with the bot.

## What he sees
1. `/apps` in Telegram, or the message that work is waiting for memory, shows at most three apps that are safe to suggest: name, memory, idle time, one button each: "Close ego lite…".
2. The tap asks once more in the same message: "Close ego lite on office? Unsaved work in it may be lost." Buttons: "Close it", "Keep it open".
3. The message becomes the outcome: "ego lite closed, about 3.6 GB free", or "ego lite did not close; it may be asking to save. Nothing was forced."

In his language (`telegram.lang.ts`).

## The switch
`telegram.closeApps` in the config, **off** until he turns it on himself on the Telegram settings page of the dashboard. That click is his confirmation of the protection change.
- Off: no buttons, `/apps` only lists, and an old button answers "This is switched off".
- Only his page changes it. An agent, a manager (`app_change`, `config.set`), a helper and an edit of the config file by an agent's tool are refused and audited, as with the other protected keys. No text in a chat turns it on.
- It is read again at each tap, so switching it off works at once.

## Rules
- Only a button press counts. Text, voice, a forwarded message, a manager's words and `telegram_send` never close anything, and no agent tool can issue such a button.
- The press goes through the existing `redeem`: paired owner, private chat, the same message, not expired, once. The list's buttons live 10 minutes, the second question 2 minutes.
- The button's stored target holds the identity the page uses (asn, pid, start time, bundle id). `quitApp` rechecks it and refuses a changed, protected or front app. The app must also still be idle and suggested at the second tap; one he uses again is refused.
- Mode `quit` only, fixed in the code. No `force`, no `show`.
- One close at a time. The wait of about 10 seconds does not hold up other Telegram messages.
- Every attempt and refusal goes to the audit as `telegram:<user id>`, with the outcome.
- Privacy mode: no names and no buttons.
- App names are data: one line, cut, no markup, no commands.
- macOS only; elsewhere `/apps` says it is not available on this computer.

## Files
New `src/telegram/telegram.apps.ts` (list, question, press; scan and quit injectable). Edit `telegram.{contracts,callbacks,inbound,host,lang}.ts`, `apps.alert.ts` (names `/apps` only when this machine's own bot sends it and the switch is on), the config schema and its protected-key list, the Telegram settings card.

## Proof before it goes live
Tests with a fake app and a fake bot; never a real quit in a test. Cases: switch off; stranger; replay; expired; another message; app restarted under the same name; app in front again; protected app; ignored quit; two presses at once; switched off between the two taps; an agent trying to change the switch by each known road. Then an independent security review. It is installed switched off; he turns it on.
