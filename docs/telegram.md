# Telegram

Connect one Telegram bot as your own channel: notifications reach your phone and your messages reach the main manager.

## Set it up

Open Settings › Notifications › Telegram. The setup guides you:

1. Open BotFather (link or QR code), send `/newbot`, pick a name and a username ending in `bot`.
2. Paste the token BotFather sends. The field is masked; the token is stored in the secret store and never shown again. As an alternative, run `claude-manager secret set telegram-bot-token` in a terminal.
3. The dashboard checks the token with Telegram and shows the bot's name.
4. Open the one-time link (or scan its QR code), tap Start, then confirm your account in the dashboard.
5. Send a test message; a checklist shows token, polling, account and test.

You also choose which manager gets your messages, which kinds are sent, quiet hours and an away (AFK) mode. Only you, on this computer or through your own ssh tunnel, can change these; agents cannot.

## What it does

- **Screenshots:** the main manager can send you a screenshot from the folders you list under Screenshots. The default is Send: the picture arrives at once, with no button to tap. Ask me first (Send and Discard buttons) and Off are the other modes. Limits: only the allowed folders, no secret files, 30 an hour, 10 MB (larger goes as a file). The hook denies workers the command and the tool, but a worker that runs it from a script file is not seen (the host cannot tell a worker from its main session), so choose Ask me first if you do not trust every worker. See [policy.md](policy.md).
- **Conversation:** the manager knows a message came from you on Telegram. Its answer comes back to the chat, and for 3 hours after your last Telegram message so do the results it finishes later, until you write to it from the dashboard; quiet hours and the Done switch apply to these. Reminders it sets in that chat (in 1 hour unless it gives a time) and tasks it creates while answering your message are sent there when they fall due or are done. A message sent while work is running tells the manager what is still open.
- **Questions:** a question a manager files for you arrives with its answers as buttons (the recommended one is marked); one tap answers it. After quiet hours or sleep mode, the held ones follow. "ya semua" or "yes to all" with two or more open questions shows each recommended answer and one Confirm. An answer never allows a push, deploy or release.
- **Close an idle app (macOS):** `/apps` lists up to three apps that are safe to suggest closing. It is on by default; turn it off in the dashboard's Telegram settings, on the computer that runs claude-manager. Each app has a button: one tap asks again, a second asks the app to quit. Nothing is ever forced, only a button press counts, and no agent can do it.
- **AFK:** while you are away, each message you send carries a note that asks the manager for a short, phone-sized answer.
- **Remotes:** Link gives a remote this bot, send-only, so it can tell you about blockers and approvals while this computer is offline. The token goes over ssh on stdin. Your replies still come to this computer. Unlink takes the link back.

## Limit

Pairing and token changes are guarded by a per-boot dashboard key that agents are blocked from reading. Any other program running as your user can read it.

The conversation also appears in the dashboard's [Inbox](dashboard.md).
