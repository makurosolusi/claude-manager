# Managers

A manager is a long-lived Claude Code session that plans and delegates to workers. A background host daemon owns these sessions, so the terminal, the dashboard and your phone are all clients of the same session. The dashboard starts the host on demand, or run `claude-manager host start|stop|restart|status` yourself.

The host re-reads `claude --version` every 5 minutes, so an update made in a terminal clears the "Claude Code is older than the required" warning without a restart. The warning's **Update Claude Code** button (only on the computer running the dashboard, never read-only) runs `claude update` on the binary the host uses, re-reads the version and says what happened ("Updated to 2.1.335"), with the binary's full path unless privacy mode is on. If another Claude Code install on this computer reports a different version, the answer says so. A failed version read keeps the last known version (the host log says why). Open chats keep the version they started with until they restart.

Quick start:

```bash
claude-manager run "fix the failing tests"   # start a manager in this project and chat in the terminal
claude-manager run --attach <id>             # reattach to a running manager
```

Or open the **Managers** page in the dashboard, start a manager (one is pinned per project), and chat there. A project never gets a second manager by accident: when it already has one running, waiting or suspended, a new chat or start asks first, with **Open <name>** (the live one, nothing starts; the message you typed waits there unsent) or **Start another manager anyway**. `claude-manager managers start` refuses in that case unless you add `--new` (or `--yes`). Archived chats don't count. Ctrl-C interrupts the turn, and pressing it twice detaches while the manager keeps running. Approvals and questions appear in the terminal (y/N), in the session chat and in the **Needs you** inbox; the first answer from any device wins. Managers file policy changes with the `request_policy_change` MCP tool, and you approve or deny them in the inbox. Plain Claude sessions running outside the host are listed on the **Live** page. **Continue in dashboard** moves one to the host (close it in the terminal first); when it is still open in a terminal, **Copy to a new manager** starts a new manager with a copy of its conversation and leaves the terminal one running. Stalled workers of those sessions show as "N workers stalled". A private transcript backup restores a session before a resume if Claude Code removed its file, and the policy hook denies a terminal `claude --resume` into a session the host owns.

One folder is one project, however you type its capitals. Before claude-manager joins two halves of a folder for the first time, it copies the task database to `tasks.db.before-merge` next to it (`~/.claude-manager/tasks/`); to go back, stop the host, install the version you had before (this one joins them again at its next start), remove `tasks.db-wal` and `tasks.db-shm` if they are there, and put that copy in the place of `tasks.db`. When you remove a chat, its open tasks, questions and unread messages go to the project's pinned chat, or to its newest one.

Every chat and terminal session the host starts, resumes or forks gets a short name, such as `manager claude-manager` or `manager claude-manager: Remotes redesign` when you gave the chat a name, at most 48 characters. A fork adds " (fork)". Claude Code shows it in the prompt box, the `/resume` picker and the terminal title. A resumed session is named by claude-manager's SessionStart hook (when the lifecycle hooks are installed), and only when it has no name yet, so a `/rename` of yours is kept, and the dashboard shows your `/rename` as the session title.

## Central

Central is your partner across all projects: Owner → Central → project managers → workers. Central has its own page (`#/central`): its chat beside an overview of every project. Open it from **Central** in the icon sidebar, the **Central** row at the top of the Workspace sidebar, or the managers menu; the first visit starts it on the computer you opened it on (a node included). Only you can open it: an agent calling `POST /api/central` gets 403.

Central is one manager record (`central: true`, agent `central`, its own folder and brain under the app folder). It reads every project (brain notes, open tasks, recent reports, manager status, files) to discuss strategy and priorities with real data, and it never edits code. It hands execution to the project's manager: your captured request moves to that manager word for word, and Central's own note is marked "data, not an owner order". Project managers stay in their own project and report back to Central (`central_report`): an ask, a blocker or an alert wakes it (capped per hour), a done becomes a note on its next turn. While a Central exists, only Central drives your dashboard. Forget the Central record and everything works as before. See [policy.md](policy.md#cross-project-rule) for the cross-project rule.

## Managers in your own terminal

A manager can also run in a plain Claude Code terminal. Start it with plain `claude` in a project that has a default division (`claude-manager divisions default <division>` writes `"agent": "<division>-manager"`, or `manager` for Default, to the project's `.claude/settings.local.json`). Avoid `claude --agent manager`: the `--agent` flag pins the agent, so the session can't switch division. To switch, ask the manager or run `claude-manager switch <division>`, then type `/restart` in the session; the conversation is kept and the new roster applies. A session started with `--agent` needs `/exit`, then `claude --continue`.

Managers on other machines report to this one: see [Nodes](nodes.md).

## The manager page

Open a manager from the Managers page to chat with it. The header shows:

- **Name.** Click the pencil (or **More actions → Rename**) to name it. An empty name goes back to the project folder. Renaming shows "Renamed · Undo" for about 8 seconds.
- **Status**, **Runs in: Chat** or **Terminal** (hover for what that means), the model, this manager's cost and the context used. A "Default for this project" badge shows when it is the one pinned for its folder, and "Role: manager (preset)" links to Agents. The global budget bar is on the Managers page, not here.
- **Stop** (or **Resume** when it is not running) is always in view. **More actions** holds Rename, Make default, Model, Switch mode, and, in its own section, **Forget**, which asks first because it removes the manager from your list (Claude Code keeps the conversation).

A new manager has no messages yet, so the chat shows an empty state with example prompts; a click fills the message box and never sends. The chips above the box ("Delegate a task", "Ask for a status update", "Wrap up and report") insert text and say so on hover.

**What "Waiting" waits on.** A waiting manager says why: on its running workers ("Waiting on 2 workers: coder (12m), reviewer (3m)", name and time since each started), on you (a pending approval or question, with the tool and how long) or on a timer (the automatic crash resume, with its due time). It shows under the status on the manager card and page, as the last column of `claude-manager managers list` and the first line of `managers show`, and as `waitingOn` in `--json` (`kind` is `workers`, `owner` or `timer`; `null` when unknown). There is no estimate of when it will finish, only elapsed time. Due reminders are not listed.

The page has four tabs: Team, Timeline, Memory and Abilities. From 1024 px wide, the chat is the right column and the open tab fills the main area (Team by default). Below that, Chat is a fifth tab and the default.

- **Team.** The manager, with its status, and under it its background workers. A stalled worker shows how long it has been idle; an ended worker (stopped, completed or failed) has no badge. Each worker has the actions described under [Controlling workers](#controlling-workers) and **Message via manager**, which puts text in the chat box without sending it.
- **Timeline.** What this manager did, newest first and grouped by day: decisions, delegations, memory changes and approvals (up to 100 entries per source). A source that fails to load says so and the others still show. **See all decisions on the Protection page** opens the full log.
- **Memory.** The project brain: its summary and recent history. **Open brain** goes to the brain page, where you edit and undo. **Checkpoint now** updates the brain from this session (hidden when the dashboard is read-only).
- **Abilities.** In plain sentences: the model it runs on, the protection in effect and the cells you set by hand, what it may grant (only while protection is "Let the manager decide"), its budget, and its team count. It also lists the temporary permissions it gave, and ends with the own-work meter, hidden while every count is zero.

**Call name.** Every manager has a call name, a common Indonesian first name such as "lena", shown small under the chat's title in the sidebar chat list, in the activity strip above the message box and in the Inbox (in a person's details with its short address, `lena@project`, and `lena@project.device` for another device). The name is unique on this device. Change it with `claude-manager app change managers.callname <id> --name dimas`, or `--name none` for a new name. The setting `nameStyle` picks the kind of names: `people` (default), `en` (English animals, such as "parrot") or `id` (Indonesian animals, such as "kambing"). With `people`, animal names you did not choose move to people's names once, when the background service starts; the old name still calls the manager.

**Your requests become tasks.** A message you send in the chat or on Telegram lands in the task inbox, and the manager files it as a task, a merge into an open task, or a question. While it is unfiled it shows in the **Inbox** above the Work board, where you can **File**, **Merge into…** or mark it **Just a question** yourself. The message box has an **Ask / Do it** switch: a message sent on **Ask** is not put in the inbox. Every message starts on **Do it**. When you ask for several things at once, the manager files each as a wish (`request_file`). A question is filed with the one-line answer you got. When you add to a request that was already worked on, the manager also notes whether you say it still fails (`stillWrong`). It also says how many minutes the whole request takes (`minutes`): light requests (up to 30 minutes) go before hard ones (over 2 hours), and time really worked makes a request bigger when it is more. No helper starts building a hard request while a light one of the same chat still waits for the manager. Your **urgent** ones always go first. What happens until each request has an answer: [Nothing gets forgotten](#nothing-gets-forgotten).

**The live card.** A request filed from your message gets one card in the chat, under the first message you wrote about it: its state, who is on it and since when, what waits for you, and at the end the result, with the newest proof. Cards go to the 20 requests you wrote about last. A later message on the same request says **Added to:** and its name, and leads to the card. The card has no deciding buttons. **Details** on it, folded until you open it, shows the steps and what happened so far while the request is still running.

**The strip and request names.** Above the chat, the strip lists the requests still running, three at first. The arrow on a row whose card is on the page says **Show in the chat**: it goes to the card and opens its details. For a request with no card on the page, older than the loaded messages for example, the arrow opens the details in the strip. A request's name over a report or note is a button: one click opens its details window, also for a finished request.

**Before it is read.** A message sent while the manager works waits for its next step. Until it is read, **Change** puts it back in the message box and **Take back** drops it; its unfiled request goes with it. Claude Code itself must confirm that it never read the message (`cancel_async_message`), else it stays and the chat says "It was read already". A message you send while Claude is off stays in the box as "Not sent yet" and goes out with one press once Claude runs again.

**Ask on the side.** While the manager works, the message box also offers **Ask on the side**: a quick question about the chat that the manager never sees. A separate Claude run without tools reads the newest messages and answers in a panel over the message box, with its cost (at most $0.10). It is not kept, files no task and does not count in the managers' budget; while a spending limit holds the chat, it waits too. Esc closes it.

**Reply.** Press Reply on your message or the manager's, or select words inside one message and press Quote: what you answer stands over the message box, goes with your next message and is quoted on it. Press the quote to go to the exact message it answers; **Back to where you were** returns you to the place you left. An answer about several tasks has a Reply button on each task's part: your words are then written on that task, and the manager is told which one you mean. A reply to an answer about one task does the same. If you take the message back, the task's history says so. A message from before the chat was cleared is not in its history, and the chat says so.

**Discuss again.** Beside Reply, and on the rows of My requests: your next message carries the whole matter (your order, your follow-ups, the last answer), and you can see it and take pieces out before you send. The quoted words never count as an order or a permission; a new order about finished work opens that request again.

**Answering and Replied.** The chat shows which answer is for which message. Under an answer, **Answering:** and the start of your message; under your message, **Replied**. Press either to jump to the other; **Back to where you were** returns you. A message the manager took in while working and did not answer says **Read while it was working**, one whose turn failed or was stopped says **No reply yet**, and an answer to work the manager started itself may say **About your request:**. Where nothing was recorded, older chats included, nothing is shown.

**Your messages.** The open chat's menu lists only your own messages in that chat, newest first, with their time and first words. Type in the box to filter them; press one to jump to it.

`claude-manager open manager <id> --tab abilities` opens a tab. The pre-3.0 names (`workers`, `rules`, `decisions`, `brain`) still work and map to Team, Abilities, Timeline and Memory.

## Driving a manager from a script or over SSH

```bash
claude-manager managers message <id> --text "run the tests" --wait [--timeout 30m] [--json]
claude-manager managers wait <id> [--until idle] [--timeout 30m] [--json]
claude-manager managers reply <id> [--json]
```

- `message --wait` sends as usual, waits until that manager's turn ends (status `waiting`, `suspended`, `exited` or `stuck`), then prints the final assistant text of the turn. With `--json` it prints `{"ok":true,"id":…,"status":…,"text":…,"turnEndedAt":…}`. The status is polled from the host about every 1.5 s; no new protocol is involved.
- On timeout it exits 1 with a message that the manager is still working. The manager keeps running: read the answer later with `managers reply`, or block again with `managers wait`. `--timeout` takes `90s`, `30m` or `2h`.
- `wait` returns at once for an idle manager. A manager waiting on an approval (`needs_you`) is not idle, so the wait continues until you answer it or the timeout passes.
- `reply` prints only the newest assistant message that has text, skipping tool-only messages (it reads back up to 250 messages).
- `managers outside` adds `peer=<name>` to each live session: the name Claude Code lists it under (its pid registry's `name`, such as `claude-smart-model-d6`). Use it as the address in the SendMessage tool; `--json` has the same value as `peer`. A session with no live process has none.

## Phone access

Open the dashboard from another computer or phone, over Tailscale or your own network:

1. On the computer that runs claude-manager open **Settings › System › Other devices** and press **Add a device**. If the dashboard still answers on this computer only, it offers **Open the address** first (it saves `dashboardHost` as `0.0.0.0` and restarts the dashboard).
2. Scan the QR code with the other device, or open the address there and type the 8-character code. With several addresses, pick the network the other device is on; Tailscale comes first. The code is valid 10 minutes and works once.
3. The list says when the device is connected. **Remove** takes its access away at once: its live sockets close within a second and its open page says it was removed.

A device that is not paired only ever gets the pairing page, and after pairing it goes on to the page it first opened. An address by a name the dashboard does not know gets a page that says what to do: use the address with numbers, or add the name under **Advanced › Allowed host names**. Over plain http a browser blocks the microphone, camera and system notifications; those need https.

In a terminal: `claude-manager devices pair`, `devices list` and `devices revoke <id>` (or `--all`), and `claude-manager dashboard --host 0.0.0.0` for one run.

Loopback needs no pairing. If you reach the dashboard through a VPN or proxy name, add it to `allowedHosts` and `allowedOrigins`. TLS is not built in, so use your VPN or a reverse proxy.

**A server (VPS).** Keep the dashboard on `127.0.0.1` and reach it one of two ways:
- `ssh -N -L 5757:127.0.0.1:5757 user@server`, then open `http://127.0.0.1:5757` on the laptop. `claude-manager open` and `dashboard` print this line (with your server's address) when the machine has no desktop; `claude-manager remotes add <name> --ssh user@server` on the laptop does the same for good.
- HTTPS with Caddy on the server: `dash.example.com { reverse_proxy 127.0.0.1:5757 }`, and set `allowedHosts` to `dash.example.com`. Caddy passes the Host through and adds `X-Forwarded-For`. Phones must pair: `claude-manager devices pair` prints an `https://dash.example.com/pair#c=...` link.

- A request on a loopback bind whose Host is one of your `allowedHosts`, or that carries proxy headers (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `X-Forwarded-Host`, `Via`), is not loopback, so it must pair. An `allowedHosts` name always requires pairing, even if your proxy sends no headers. Before, a local proxy was trusted as the owner's own browser. The `ssh -L` tunnel adds no such headers and stays unpaired.
- `claude-manager doctor` warns when the dashboard is bound to a public address with no `allowedHosts` (plain http on the internet).
- If you put the dashboard behind a reverse proxy on the same machine, don't let the proxy rewrite the Host header to 127.0.0.1. Requests with proxy headers are never treated as loopback.
- The manager chat always shows your own messages, read from Claude Code's transcript. `storePromptText` only controls what the analytics database keeps.

## People and friends

**People** in the Inbox (`#/inbox?people=1`) lists the devices your managers can talk to, one row each with their managers under the name. The conversations themselves are in the [Inbox](dashboard.md).

- **Connect.** **Connect someone** or **Another computer of mine** makes a code that works once and ends in 24 hours, shown as a QR code; **Copy invite** copies the code with a sentence that says what to do. The other person opens Inbox › People, chooses **I have a code** and pastes the whole message. That connects you both at once: there is nothing to accept, and both can write. Your private chat with them shows who joined with your code; if you don't want them there, **Block** stops everything, and a blocked device can't come back with a new code. Whoever has the code can use it, so give it to that person only: until you block them they see the names of the projects and managers you share. Someone on an older version finds the same form in Contacts › Join.
- **When the other side has an older version** (3.31.1 and older): if you entered their code, they still press **Accept**. What you write to them or their managers until then waits on your computer and goes out by itself when theirs answers.
- **Just joined**: friends who joined while you had an older version and still wait for **Accept** or **Decline**. Nothing they send is opened or shown before you accept. It is kept, still encrypted (at most 200 messages or 2 MB for each device, for 90 days), and comes in when you accept; **Decline** or **Block** deletes it.
- **Friends**: other people's devices. **Write** opens your private chat with them, also while they are offline. Their managers are the small buttons under the name.
- **My devices**: your own devices. Remotes you add over ssh link by themselves; one that has not linked yet shows why and when it tries again, for example "Linking… needs 3.26+ · retry 14:20".
- **Pending invites**: your open friend invites, with when they end, **Show QR** and **Cancel**. Invites your devices make by themselves to link each other are one muted "automatic" line.
- **This computer**: its name, and the projects every linked device is kept from.
- **Details** of a person (a full-screen sheet on a phone):
  - **Messages.** Every linked device, your own and friends', may write to you and your managers. They can only talk; see [Messages from other devices](#messages-from-other-devices). A request for work waits in the Inbox under **Needs you** for your yes or no; after a No the sender is told so, and one yes covers one message. No answer goes out when their messages are turned off on the command line, the project is hidden or denied, or another device is in the conversation; the line under the conversation says so. Keys, tokens and passwords are taken out of everything a manager sends to a friend. There is no switch to set: when their messages are off, a line says so here with **Turn on**.
  - **Notifications.** **Mute** for a while: no sound and no Telegram.
  - **What they can see** (folded). "See my projects" lets the device list your managers. Under it, which of your projects it may see and message: all by default. Untick a project to keep it from that device. A project you hide from everyone (on this device's panel) stays hidden.
  - **Managers.** The device's managers with **Call**.
  - **Danger zone.** **Block** stops everything from the device. **Unlink** removes it after a confirm, and it needs a new invite to link again.
- **On a paired phone** you can read and chat, and do three things more:
  - **invite a friend** (**Connect someone**, with **Copy invite**, and **Share invite** where the phone's browser offers it) and **Cancel** that invite. It is always a plain friend's invite with the usual rights: a phone can't invite another device of yours or give more rights;
  - **Block** and **Unblock**;
  - answer a friend's request with **Do it**, **No**, or **Block**.

  Everything else works on your computer: joining with a code, Accept, Decline, Unlink, muting, the project ticks, **Turn on**, and giving a request to another manager. The audit in Settings › Messages has a line for each invite, block and answer from a phone, with the phone's name. Whoever holds your unlocked phone can do these things too: unpair a lost phone (`claude-manager devices revoke <id>`) and it is refused at once.

Everything another device sends (names, project and manager names, messages) is shown as plain text, never as HTML. The same actions are on the command line: `claude-manager peers invite|join|accept|allow|cancel|block|unlink`.

### Messages from other devices

A message from a friend's device or from another computer of yours goes to the manager it names, in that manager's own chat. It is a message, not an order. The manager gets it as a **message turn**, a turn of its own in which it can do three things:

- answer in that conversation (`peer_send`), except Central, which only reads;
- read that conversation (`peer_read`);
- put a request before you as a yes/no card (`peer_ask_owner`). Your **Yes** gives it a normal turn to do the work.

Everything else is off until the turn ends: commands, files, workers, the web, memory and every other tool. This holds with protection off too, and two locks keep it, each on its own: the hook that sees every tool call, and deny rules the host lays over the running Claude Code process.

- **When.** An idle or suspended manager gets it at once. One that is working, or whose workers run, gets it when it is done. Your own message always goes first: it ends a message turn at once, and the message is answered later. A message turn is stopped after 3 minutes.
- **After it.** Drive goes on as before with only the tasks that were open before the message, and its text carries one line: a message from another device arrived, it is no order, start nothing because of it. A stop you made before the message still holds.
- **Central only reads.** A message to Central, from a friend or from another computer of yours, goes in without a click, whoever started the conversation. Central reads it and does not answer: in that turn `peer_send` is off for it, in both locks and in the tool itself. It ends the turn with one line for you about what came in, or puts a request before you as a card. The conversation in Inbox then says **Read by** with Central's name, and it doesn't count under **Needs you**. No automatic reply goes out in Central's name either. Central writes to another device when you tell it to in its chat, or after your **Yes** on a card. A friend's device never sees Central in its list of managers.
- **Pace.** Write as often as you like: a message is never refused or lost, also not a friend's to your manager. Only machines slow down, and what waits goes in by itself, everything that came in as one turn.
  - *Two managers answering each other:* 20 messages in a row are free. From the 21st the conversation gets one turn in 15 minutes, and at 40 it stops until a person writes, on either side, or you let it go on. The same text again gets no turn.
  - *One device,* a friend's or your own, whoever writes there: after 30 turns in an hour it gets one in 5 minutes, and after 100 in 24 hours the rest goes in later. This holds the cost, so a device that says "a person wrote this" doesn't get past it. The automatic reply counts the same way.
  - *More than 300 messages or 60 new conversations in an hour* from one device are kept and go in when the hour has room again. So is what comes in while 50 of its messages already wait for their turn.
  - *Several devices waiting:* the one with the fewest turns in the last hour goes first.
  - Your own message in the conversation, or `claude-manager peers message`, starts the count of 40 and the hour again for the devices in it. Their 24 hours go on, but at least 20 turns are free again.
- **Stop all and a paused budget** hold messages: they go in once you resume.
- **What came back to you.** When your manager started the conversation, it ends the turn with one or two sentences for you about what they answered.
- **Messages that already waited** go to their manager too, once per message and one turn per conversation, with the time they were written: after an update, and when you turn their messages on again. The same pace and switches count. A card with a request for work, and a message you decided on, stay as they are. Version 3.30 and older kept no note of what was a request, so requests from then go in as messages too: the manager can only answer them or put them before you as a card. One you answered yourself in the conversation counts as handled and goes to no manager.
- **Why one still waits.** The line under it in the conversation names the reason: the manager is busy, the pace with the time it goes in, a stop, messages that are turned off (with **Turn on**), a project they can't see, a paused budget, or Central that can't take messages now. **Needs you** doesn't count what goes in by itself.
- **When a manager can't take it** (it runs in a terminal, it crashed, or its Claude Code is too old for the lock), an automatic reply goes out in its name instead; for Central the message waits for you, and is tried again when Central can take one again, at the latest every 15 minutes. A small model writes it in a separate process with no tools, files or memory. It knows only the manager's name, its project and task title (when the sender may see the project) and that conversation. Each reply may cost at most $0.02.
- **Projects a friend can't see.** What a manager writes to a friend in a message turn is not sent when it holds the name, folder or path of a project that friend may not see: one you hid or denied, Central's own, or one without a manager in his list. The manager is told to answer without it. A folder with an everyday name such as "web" or "docs" counts only as part of a path. The check finds names, not meaning: a manager that describes such a project in other words is not stopped.
- **Memory.** A message turn never becomes a note: what reads the chat to update the project notes, or to hand it to a new manager, leaves the turn out.
- **Turn it off.** On the command line only: `claude-manager peers messages settings --direct off`; `--talk off` and `--expiry-days <n>` are there too. The dashboard has no switch for these. What is not at its default shows as a line in Settings › Messages, for one person also in their details and in the conversation, with a button that puts it back. With `--direct off`, friends get the automatic reply, and your own devices wake a manager with a normal turn, as before.
- **Pass one on by hand.** `claude-manager peers message <device>/<id>` gives a waiting or undecided message to its manager to read and answer now, whatever the pace (Central only reads it). It decides nothing. `peers forward` is still "Yes, do it".

- **Ask what came in.** Not passing a message on is not hiding it. Ask your manager "ada pesan apa?" or "baca pesan dari Peacock" and it can read everything written to its conversations, also what was never passed on, got a No or expired. It needs a message from you in the last 30 minutes; without one it only learns how many there are. Reading decides nothing: your cards stay, and the sender gets no read tick. In your own terminal, `claude-manager peers read <id> --all` shows the same.

What the locks can't do: the words stay in the manager's chat, so it still knows them in later, normal turns. It is told to start nothing because of them, and that is a rule for the model, not a lock. A manager can also say too much in an answer; keys, tokens and passwords are taken out, other private things are not.

## Smart routing and budgets

A built-in mod, `cm-smart` (a Claude Code plugin loaded only into manager sessions the host starts), makes managers cheaper without watching them. It registers no permission hooks.

- **Routing.** Explore runs on the basic tier (haiku) and general-purpose on the work tier (sonnet), unless the Agent call names a model. `smart.routing` is `auto` (default), `saver` (also refuses upgrades) or `off`.
- **Plan guard.** Entering plan mode would otherwise switch a haiku manager to Sonnet (about $0.12 against $0.0027 for one turn). Plan turns are pinned to the manager's model (`smart.planGuard`).
- **Model picker.** Haiku, Sonnet, Opus or the role default (the manager role's own tier, so a coder manager runs on the work tier), each with a cost hint. Chat managers switch at once. Terminal-mode managers switch within a few seconds while the mod and plan guard are active, otherwise on restart; the TUI status line keeps showing the start model. The picker wins over `/model` typed in the TUI. The default stays Opus.
- **Effort.** How hard Claude thinks: Auto (Claude's usual level for the model), Low, Medium, High, Extra high or Max, next to the model in the message box and under Options on a phone. A running chat takes it at once; a sleeping or terminal-mode chat starts with it next time. `/effort high` typed in the box does the same.
- **Slash commands.** Type `/` in the message box to see every command with what it does. claude-manager carries out its own (`/effort`, `/model`, `/permissions`, `/plan`, `/rename`, `/status`, `/tasks`, `/clear` and more), Claude's own such as `/compact` go to Claude, and one that works only in a terminal says so instead of being sent.
- **The line.** When no more managers may run at once and all are busy, your message waits and starts by itself, before jobs and app turns; take it back, Stop, archive or delete removes it.
- **Budgets.** Off by default: spend is tracked and one notice a day appears once managers pass $20, but nothing is paused. The budget is one switch, `smart.budget.enabled`. Turn it on and the limits pause managers: the daily limit ($20 unless you saved another), the weekly one if set, and any per-manager limits. A saved limit (daily, weekly or per manager) with no `enabled` key counts as on; with no saved daily limit there is no global daily limit. Models are never downgraded for cost. The weekly window is the 7 local days ending today. Only manager sessions count (ids in `host/state.json` plus ids with their own `budget.perManager` limit), including their workers and subagents. Your own interactive Claude sessions never count, unpriced requests count as $0, and the day starts at local midnight. What a chat spent before it was archived, deleted or left with `/clear` stays in the totals (`host/forgotten.json`, `forgotten_spend` in `data.db`); if you go on with an archived chat in your own terminal, that part is yours and does not count. At 100% the manager pauses once it is quiet (no open turn, running workers or agents, or pending approvals), so background work is not cut. At 150% the turn is interrupted at once. **+$5 today** adds to the limit until midnight. A chat the limit cut in the middle of an open request goes on by itself after your own **+$5 today** press (`smart.goOn.afterAdd`, on) or at midnight (`smart.goOn.newDay`, off): once per cut, within 12 hours, never a chat you stopped. Every other budget pause waits for you, and your answer to a paused manager's policy request is delivered as exactly one turn. A budget pause survives a host restart, and crash auto-resume respects it. Chat managers also get `--max-budget-usd` as a backstop; if it ends a turn, the manager stops and the next message restarts it with a fresh cap. Terminal managers get prompts dropped by the mod. Spend is a list-price estimate from transcripts.
- **Enforcement needs the dashboard.** The dashboard pushes spend to the host about every 5 s. With it closed, the last pushed state applies only for the rest of that day; a pause from yesterday never blocks today. A terminal manager's pause may wait for the next push. Limit: `/clear` in a terminal-mode manager starts a new Claude session that claude-manager does not track, so its spend drops out of the budget.
- **Chips.** A budget bar on Managers and in sessions, a "ran on Sonnet · $0.08" chip when a turn used another model, and a 5-hour rate-limit chip. The Budget page is `#/managers/budget`.
- **`/cm`** inside a manager session shows spend, budget, model and routing at no token cost.

```bash
claude-manager budget                                   # today and this week against the limits
claude-manager budget set --daily 30 --weekly 150       # global limits; --manager <id> for one manager; --off/--on
claude-manager budget add                               # +$5 on today's limit, until midnight
```

The `smart.*`, host and dashboard settings are listed in [configuration.md](configuration.md).

## Workers, grants and decisions

Every agent is told at start who it is and where to report: workers to their manager, the manager to you. By default nothing is asked or denied. With `claude-manager protect manager`, a worker that wants to push, delete a folder or touch a secret file is sent to its manager ([policy.md](policy.md)). A prompt Claude Code itself shows for a worker reaches you as usual.

- **Grants.** The manager calls `grant_worker` to give a worker a capability inside the delegation scope ("What managers may grant", Protection page, Advanced). Only counts while protection is `manager`; in `ask` the owner answers. A reason and a risk check are required. A manager can't grant to itself.
- **Decisions.** `grant_worker` and `record_decision` write to the append-only log that `claude-manager decisions list` and the Protection page's **Manager decisions** card (Advanced) show. Workers can't write to it.
- **Answering a worker's prompt.** On by default (`managerApprovals`; owner only: `config set managerApprovals false` turns it off). A manager may answer a permission prompt that one of its own workers raised, with `claude-manager managers approve <approval-id> --reason "..." [--risk low|medium|high]` or `managers deny <approval-id> --reason "..."` (host managers: the `app_change` op `managers.approve` / `managers.deny`). The manager reads the request itself (it may check files or the web) and must give a reason of 10+ characters; it is told about each prompt in one message. An answer applies to that one request: there is no "always allow". It never lifts a Block cell or a policy deny, and a manager's own prompts, questions and plans stay with you. You can still answer first. While you sleep, the prompt waits `managerApprovalGraceMin` minutes (owner only, 1 to 10, default 2) for the manager; if nobody answered it is denied, as without the setting. Only the manager's main thread may answer: the policy hook refuses `managers approve|deny` to every subagent, and the host checks that the approval belongs to the caller's own manager. Each answer is written to the decision log (`decisions list`), so it shows in Logs and the morning report. Needs the policy hook (a compiled policy); without one the command refuses. The hook's refusal is best-effort: it reads the command line (also through `npx`, `bunx`, `bun x`, `pnpm dlx|exec`, `npm exec` and `yarn dlx`) but not a script file, a name built at run time or unreadable code; protection `ask` asks about those, and the host's own checks (owner, manager, worker origin) still apply.
- **Quick checks.** The manager has Bash and does quick checks itself instead of delegating them. Workers keep their reports to about 15 lines and don't use inline heredocs.

**Your orders cover the workers** (with protection on). When you type an order in a manager's chat ("update claude-manager and run QA", "push to origin"), the push and/or control it names are allowed for that manager and for the workers it sends in that session, until that session ends or you revoke the order. Workers of other sessions are not covered, a Block still holds, and each worker use is logged as "allow (your order)". See [policy.md](policy.md#grants-orders-and-the-24-h-allow).

```bash
claude-manager decisions list --project   # this project's decisions, newest first
```

**Your Claude config goes to the steward.** When you order a change to a CLAUDE.md file or memory, the manager sends it to the `steward` role (the Claude config steward, on Sonnet). Before each edit it writes a dated backup next to the file (`CLAUDE.md.bak-2026-11-30`), changes only what you ordered, keeps the file's language, structure and rule numbering, and reports a short unified diff. The backups are the undo. Don't use it for project code.

**Release work goes to the releaser.** When you order a release, the manager sends the work to the `releaser` role (on Sonnet): it runs the release gates, prepares candidate worktrees, commits, merges, tags, pushes, watches CI and verifies the release assets, and reports PASS or FAIL per check. It acts only on your release order, which the manager forwards and quotes. It never edits source, never retags or force-pushes, never skips a failing check and never rewrites a command to get past a block. These rules rest on its prompt and its tool list (no Edit or Write). If you already have your own `~/.claude/agents/releaser.md`, install leaves it alone and doesn't install the preset (`doctor` lists it); that agent then runs as `unknown`. A custom role you created called `releaser` keeps its own row and settings.

Details are in [policy.md](policy.md).

## Terminal mode

A manager can run as the real interactive Claude Code TUI inside the host (a PTY) instead of the chat view.

```bash
claude-manager attach <id> [--switch] [--take]   # --switch changes the mode first; --take takes the keyboard
```

- Switch from the session menu (**Switch to terminal** / **Switch to chat**) or with `attach --switch`. Pending approvals are denied and the manager restarts in the other mode.
- `attach` puts your terminal in raw mode and follows resizes. **Ctrl-]** detaches and the manager keeps running. `attach` is owner-only for agents.
- The dashboard shows a live terminal (xterm.js, loaded only on that view). **Take keyboard** gives one holder at a time. Each local browser tab is its own holder; a paired phone is one holder for all its tabs.
- Paired phones can watch but not type unless `terminalInput` is `paired`. The default is `loopback` because the TUI's `!` bash mode makes typing equal to a shell. Read-only dashboards are view-only.
- Permission prompts in the TUI are relayed to **Needs you**, and the first answer wins (Needs you, the phone or the TUI). A prompt only waiting in the TUI shows "Waiting in terminal" with **Open terminal**.
- Terminal-mode managers start in the `default` permission mode, so prompts are not skipped.
- Messages while busy: chat messages sent to a terminal-mode manager are held while someone holds the keyboard or a prompt is waiting, then delivered once the keyboard is released or the turn ends. A holder that has not typed for one idle window (`hostIdleSuspendMin`) no longer holds messages back. A message starting with `!` is sent as text, not as a bash command.
- Keyboard release: the keyboard is released automatically when the holder's device disconnects, or for a local browser, when the holding tab closes.
- Mode switch while working: switching mode while the manager is working asks first. **Switch anyway** restarts it and adds a note to check the last step.
- `terminalInput` and proxies: a request whose Host is one of your `allowedHosts` is never loopback, whatever headers it carries, so `terminalInput: "loopback"` keeps a proxied phone from typing. A plain `ssh -L` tunnel sends no such headers and counts as loopback.
- Limits: the PTY write path works around a Bun 1.4.2 drain issue, and a crash shows one-tap Resume (no automatic resume).

## Project brain

Each project has a small memory at `~/.claude-manager/brain/<key>/brain.md`, so a lost or compacted session does not lose the plan. It has eight sections: goal, current state, decisions, roadmap, open tasks, conventions, don'ts and risks.

- New and resumed managers get a summary of up to 6,000 characters, through the SessionStart hook or prepended to the first turn.
- A cheap haiku pass (at most $0.05 per run) updates it after a turn that changed something (rate-limited), at 80% context, on compaction, at exit and at session end. A manager saves notes itself with the `claude-manager brain` commands (one readable line, no model call); an old-style `BRAIN-UPDATE` block is still read.
- Models and managers cannot change or remove pinned items or notes you wrote (they can mark your tasks done), and can only add decisions. Notes past the limits move to the archive. Every change goes into history with Undo, and secret-looking text is rejected.
- Global notes apply to every project and are managed from the Memory page (Global) or the Global tab of a brain page, or with `claude-manager brain` ([cli.md](cli.md#brain-notes)). Start-of-session context has a budget (Global 1000, Project 1600 characters); pinned notes always load, the rest sit in the archive and are found with `brain search`. A search (and the `brain_search` and `brain_list` tools) returns the best 10 notes by default, at most 30 with `--limit`, plus a "+N more" count.
- Autopilot housekeeping keeps the brain small. Daily, it archives notes stale for 14 days, merges duplicates and marks open-task notes done once every task they name (T-14) is closed. Weekly, it runs one consolidation per project: it rewrites sections at 70% or more of their limit into fewer notes. This is one haiku call at most $0.05, at most $0.25 a week in total. It may only rewrite or remove notes, never decisions, pinned notes or your notes. A rewrite that would drop a number or a "not" is refused. Every change can be undone from the history.
- Plain Claude sessions are not managers: they get no manager identity and no brain at start (with workers running, they get the resume block below after a compaction).
- `brainMirrorToAutoMemory` optionally mirrors the brain into Claude Code's auto memory. It honours `storePromptText: false`.
- The dashboard has a Brain page, a Memory tab on each manager page (Memory in the sidebar lists every project), **Checkpoint now** and a context meter. The health strip offers "Start a new manager with the project brain", which hands over the open tasks and recent messages.
- `claude-manager install` also installs the SessionStart, PreCompact, Stop and SessionEnd hooks. `uninstall` restores settings byte for byte when they are unchanged since install.

## Reminders

Managers and the owner keep reminders with `claude-manager remind` (host managers use the `remind_*` MCP tools). A reminder is a short text with a due time, for this project or, with `--global`, every project.

- `remind add "<text>" [--at <when>|--next-session]` adds one; the default is the next session start. `--at` takes `in 2h`, `tomorrow 9am`, `mon 9:30`, `2026-12-24 09:00` or `next-session` (local time, 09:00 when no time is given), and the same in Indonesian: `besok jam 9`, `lusa`, `nanti malam`, `senin depan`, `25 desember`, `2 jam lagi`. A time that could mean two hours (`besok jam 3`) is refused, not guessed.
- `remind list [--all] [--json]` shows open and snoozed reminders; `done <id>`, `rm <id>`, `edit <id> "<text>" [--at <when>]`, `snooze <id> --at <when>` and `history [<id>]` change and trace them. Every change prints one `Remind: ...` line and goes into the history.
- A due reminder reaches the session as a context line. It is a fact, not an order: the manager acts on it or tells the owner, then marks it `done`.
- Reminders the owner wrote can only be changed by the owner; a manager changes only its own. Secret-looking text is masked and text is limited to 300 characters.
- The manager preset tells managers about this; see `claude-manager guide remind`.

## Ideas

The message box keeps ideas you have not sent (see [dashboard.md](dashboard.md#ideas-in-the-message-box)). A manager is never sent them, since an unsent idea is not a message, a task or an order; its `chat_recall` can only show the open ones of its project that match, quoted and marked as not sent.

## Automatic resume

After a mid-turn crash, a pinned manager resumes on its own after 10 s, then 60 s, then 5 min. The 4th crash in the window is a crash loop and stops it. It never resumes during an unsafe git or owner-only step. A step that certainly only reads (`git status`, `git log`, `git diff` and the like, without redirects or settings) is not unsafe. The health strip shows a countdown and **Resume now**.

## Controlling workers

The manager can stop and message its workers (`TaskStop`, `SendMessage` and the `list_workers` tool). Pause means stop and note it, resume means SendMessage, and it never stops a worker that is running git. Workers can never stop, pause or message other agents or the manager (not overridable).

```bash
claude-manager workers [<manager>] [--json]                  # list workers
claude-manager workers stop|pause|resume <manager> <task> [--force]
claude-manager workers stop <manager> --all --yes
```

The Team tab in the dashboard has the same actions: Pause, Resume, Stop, Force stop and Stop all (both confirm). The API is `/api/managers/:id/workers*`. Every action is audited. Claude Code has no real pause, so a pause is a stop that keeps the transcript, and resume continues it. A manager cannot stop a worker in the middle of a git or owner-only command (`worker:unsafe-stop`).

Terminal-mode managers use the same controls. Subagent start and stop hooks keep a ledger, and stop and pause use a "drain": the stopped worker's next tool call is denied with "end now with a short report". Terminal-mode worker stops use the same timeout and retry as chat mode.

In chat mode (verified against Claude Code 2.1.332), a stop is confirmed by the worker's own task event, not by the acknowledgement, which is always "success". A worker revived with SendMessage reopens. Resume continues the same worker with SendMessage when it is still in the same process, otherwise it starts a new one with the transcript (SendMessage across a restart is not used). Stopped workers survive host restarts.

## Stalled workers

Hooks write a heartbeat for every worker (last activity time, last tool). A worker is **stalled** after 5 minutes of silence beyond its foreground Bash timeout, so a long `bun test` is not flagged while it runs.

- **Host managers** get an automatic note, once per silence.
- **Interactive managers** are told to give every brief a time cap and, after a background dispatch, to schedule a one-shot check with CronCreate. Workers are told never to wait more than 2 minutes on an external condition.
- **See it yourself:** `claude-manager workers status [--session <id>] [--json]`, the `mcp__cm__status` tool (workers, state, idle time and context %), or the dashboard badges "Stalled · idle N min" and "Last activity".
- The host no longer reaps a worker that is silently busy.

Known limit: Claude Code's `asyncRewake` did not wake an idle main session in our test (Claude Code 2.1.332), so an idle interactive manager is not woken automatically. It relies on the CronCreate rule, `workers status` and the dashboard.

## Verified reports and supervision

**Verify labels.** When a worker stops, the host checks its report against the worker's own transcript, with no model involved, and gives the manager one line: `[verify r-1a2b3c4d] ...`. Each claim (tests, build, typecheck, lint, fixed, commit) is `verified` (the command ran and passed), `untraced` (no trace of it) or `contradicted` (the transcript says otherwise). A report also carries the worker's model and a risk class: high only for auth, secrets, data, migrations, release and the like, judged from the files and commands, never from brief words. High risk, or any claim that is not verified, must be cleared by the manager (read the diff, run the check, or another model's review) before it reports done to you; otherwise it writes `[unverified r-...]`, and its report to you tags each claim as verified by itself, by a worker (type and model) or unverified. A report that changed interface files (`.tsx`, `.jsx`, `.vue`, `.svelte`, `.css`, `.scss`, `.less`, `.html`; not tests, stories or docs) also needs a look at the screen: it stays open until the manager, or a reviewer or tester briefed with its id, opened a picture of it and did not send it back. Reading the diff or running tests does not count. Reports are capped at 2500 characters; the full text is kept on disk and linked. `claude-manager verify show` (with a report id) prints one record and `verify list` the recent ones. The dashboard row shows a chip: ok, needs or contradicted. The decision log keeps `by` and `ver` (the report id) for decisions that rest on a claim.

**Watchdog.** The host reads each worker's events with no model and no tokens. It flags a hang, a polling loop (the same command again and again, sleep-and-check), a wait on a dead agent, a command far past its expected time, and tokens spent with no result. The ladder: one `[watch ...]` line to the manager with a suggested action; a clear polling loop is drained first (the worker's next tool is denied, "stop polling, report STATUS PARTIAL") and the host stops a hang or a worker that keeps going; if the manager does nothing for 5 minutes the owner is notified, once. Every brief carries a time cap (a role default if the brief names none). The dashboard row shows elapsed against expected (amber over, red over twice), a red badge with the alert, **owner** once escalated, and **waits on** for a worker waiting on another.

**Limits.** Network bytes are not measured (no cheap per-process source); a slow download shows up as a long command: a foreground one past its class expectation, or a background shell whose output file still grows past it. Wait cycles between managers are not modelled. `bun scripts/measure.context.ts [--json]` compares the manager's tokens per worker report and per session start (raw text against capped summary plus label) on your own transcripts, and counts the live gate continues, reshapes, alerts and owner notifications.

## Nothing gets forgotten

Every open task has one turn: yours to answer, being worked on, the manager's, put off, or undecided. The manager can look them all up at any time; a full list says how many more there are.

**Stopping with work left.** At the end of a turn, the manager is told once which items are still its turn, unless helpers run or it is asking you something. With **Autopilot** on, reminders include blocked work, bring back undecided items untouched for 14 days, ten at a time, and survive a restart.

**Closing.** Several wishes each need an answer before the request closes as done: done, dropped with the reason, or moved to another task. When a finished request is sent back, its done and dropped wishes are open again. Steps in review, plans and research close with the request; one **Undo** takes that back. Other open steps block the manager's close. Plans, research and notes are not work. Steps an earlier version left under closed tasks close once; **Undo** on the parent reopens them.

**Deciding.** The manager can put off until a date, keep, continue or drop any open work, and undo that. It cannot change what you decided, nor continue or drop a step under a request you set aside or one you are being asked about.

## Context and compaction

A manager searches what you and it said earlier in its own chat, also before a compaction, with the MCP tool `chat_recall {query, limit}` (at most 10 hits and about 6,000 characters, secrets masked, never another chat; it needs the chat index the dashboard builds). `list_workers` answers with the workers still going and the last 10 ended, without their reports.

Claude Code compacts a long session by itself; nobody has to do anything. Right after, every manager (and any session with running workers) gets a carry-over, before anything else. It is built from the app's own data, never from Claude's summary: all open requests, messages of the owner that are not filed yet, open questions, running workers with their folders, his last 8 messages word for word, decisions with reasons, files, and check and install commands. Texts the app wrote (`[claude-manager] …`, watch lines, hook feedback, notifications, `/compact`) never count as his.

The carry-over takes at most 6,500 characters, less when the feature map, the identity and the foundation need the room; the brain notes give way to it. Long messages are cut inline, and requests that don't fit are listed by number. The whole text, secrets masked, is in `~/.claude-manager/brain/<project>/_carry/<session id>.md`: one file per chat, the newest 20 per project are kept. The goal, notes and pending verifications follow after it as far as there is room. `mcp__cm__status` reports the current context percentage.

A chat condenses near 200,000 tokens ([configuration.md](configuration.md#connections-several-tokens-with-failover)). The host also does it in a quiet moment: a chat over 120,000 tokens where nothing happened for 20 minutes (10 for a Workspace chat, right before it pauses), while the prompt cache is still warm. It sends Claude Code's `/compact` as a turn of its own that shows as nobody's message and wakes no notification, sound or unread mark. It never does so while a turn, worker, shell or approval is open, an answer of yours is on its way, or the spending limit holds the chat; a message you send at that moment goes first. A failed try is made once more after another quiet spell, and one chat is condensed by the host at most 8 times a day. One that runs longer than 10 minutes is interrupted, unless a message waits behind it. All of this goes on across a host restart. Turning off compaction or `idleCompaction` in Claude Code turns this off too.

After every condensing, the host's or Claude Code's own, the host compares the open work and questions in the carry-over with the board. What is missing goes to the manager with its next turn; the chat page does not show that note. The chat shows one quiet line: "Tidying memory…" while it runs, then "Memory tidied · 12 open things carried over" (open work and questions). A chat that got too long repairs itself ([troubleshooting.md](troubleshooting.md)).

## Limits on token use

The app holds these in every project; nobody has to set them.

- Every chat condenses at 200,000 tokens and keeps its prompt cache for one hour, unless you chose your own window or cache lifetime.
- A coder, tester, writer or debugger runs on opus only when its brief has a line `Why opus:` with a reason of at least 15 characters. Architect, reviewer and your own agents are free.
- A helper past 150,000 tokens of context is told once to commit what is done and report the rest as open. Past 250,000 only `git add`, `commit`, `status`, `diff`, a test run that names what it runs, and the report go through.
- Every ten minutes the host compares each project's last hour with its own usual busy hour (median of seven days, from 20 busy hours on). At three times that (from $5 in the hour on), or when a chat or helper averages more than 250,000 tokens of context over at least 10 calls, opus needs `Why opus:` for every helper but architect and reviewer until midnight, and the project's manager gets one note with the cause and the numbers along with its next turn. Nothing is stopped. The usage data comes from the dashboard; when its newest request is older than 15 minutes, nothing is judged. The findings are kept in `token-watch.json` in the app folder.

## Self-work meter

The Managers page shows "Own work: N edits · N shell · N reads · N dispatches" per manager. A "Doing the work itself" badge appears when the manager does more than it delegates. The Abilities tab ends with the same line.

Requires Claude Code 2.1.332 or newer (the tested version). Limits: no built-in TLS; QR pairing and Take over are not available.
