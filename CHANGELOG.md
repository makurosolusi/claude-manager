# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.40.0] - 2027-01-02

### Added
- **Answer at once.** Right after you send a message, the chat says what the manager looks at first, so you never wait in silence; the full answer follows as always.
- Hands-free on your Mac can close all notifications at once: ask an agent to "close all notifications" and it does so without a question, then tells you how many it closed: [Open Hands-free](#/desktop)
- **A Connection card beside the chat shows how much of your tokens is used.** It keeps itself up to date, with what is left, how fast it goes and when it runs out.
- **Agents finish a whole job on your Mac in one go.** An agent says what must be reached, and Hands-free looks, works and checks until it is done, in about half the time. You still watch, get asked before anything risky, and can stop it. [Open Hands-free](#/desktop)
- **A Machine card beside the chat shows how busy your computer is.** It says how much processor and memory are used, why only so many helpers run, and what is making it slow.
- **Videos start right away, and sound has its own player.** A video in the chat plays while it loads, also on a slow connection. Sound gets a wave to move through, 10 seconds back and forward, speed, volume, repeat and download.
- A long text you paste in the chat box becomes a card you can open, edit and send, instead of filling the box.
- **Call your manager by voice.** Press the ear button in the message box (or Alt+Shift+H), then say "hai manager", or just "manager" after a pause, however you pronounce it, and your request: it is sent for you. While the ear is on, the answers in the chat you look at are read aloud. <!-- highlight -->
- **Every open card beside the chat can be made taller or shorter by dragging its bottom edge.** Double-click the edge to let it size itself again.

### Changed
- **A big picture in chat or in a note is now made smaller for you instead of being refused.** Screenshots and photos up to 50 MB just go through; a very large GIF arrives as a still picture.
- The browser no longer asks again about a click you ordered yourself: when your own message to the chat asked for exactly that, such as deleting old drafts, the click runs without a question and the history says "You had ordered it"; an order for one thing counts once, after your No only a newer message counts, and password fields and paying always ask, now also top up, transfer, withdraw and place order: [Open Browser](#/browser)
- The Team card of a chat reads only what its bots cost, so the dashboard no longer pauses every half minute in a long chat.
- The dashboard opens faster: the chat is there first, and the cards of the right panel load right behind it.
- **Hands-free gets through its work without stopping to doubt itself.** A click or key that went out counts as done, and your agent looks at the window afterwards to see what came of it. Texts, sliders and boxes are still checked.
- Hands-free on your Mac no longer asks again about what you ordered yourself: with the default choice, sending, deleting and other risky steps now go without a question when your own message asked for exactly that, also choosing the file you told it to send; paying always asks, and "Every risky step" brings every question back: [Open Hands-free](#/desktop)
- Windows an agent opened on your Mac for a trial no longer stay open unnoticed: the agent now has to say whether it was a trial, which closes them, or whether you asked for them, and its chat is reminded when it forgets: [Open Hands-free](#/desktop)
- **Mouse & keyboard is now called Hands-free.** The page, its switches and your permissions stay as they were. [Open Hands-free](#/desktop)
- **Hands-free moves from step to step without waiting for nothing.** It starts with the first step its agent writes, no longer takes a flickering pixel for a page that is still loading, and looks at the window once instead of twice.
- **One click on the Hands-free page is enough.** "Almost never", "Allow again" and Yes to an agent's question now count at once on your Mac, without a second card to confirm. [Open Hands-free](#/desktop)
- **Hands-free lists your open windows at once.** An agent that only needs to know what is open no longer waits for pictures of the whole screen.
- **More helpers work at the same time when your processor has room.** The limit now looks at how busy the cores really are, not only at how much work is waiting in line.
- **The Overview, Projects, Roles, Sessions and Tools pages open several times faster with a long history.** Adding up the whole history held the rest of the app for up to a second each time; now it takes about a tenth of that, with the same numbers.
- **Stops patching sooner.** When you say the work goes in circles or became complicated, the manager has to think again with the internet before more changes are made.
- While a manager speaks, Pause and Stop stand in the message box beside the microphone, with the manager's name, instead of floating over the chat; on other pages they are at the bottom of the window. A voice not yet heard can be skipped. Voice messages now stand above the message box instead of over the answer.
- While a chat's memory is being tidied, a small moving scene with your manager's face now shows what is happening and for how long, and you can keep writing.
- **Every bubble in the chat says what it is about.** Notes, answers, steps, hand-off cards and proof cards carry the name of their request, and a click on it opens the request. When it isn't certain, a text says "Topic not named" instead of guessing. [Open Workspace](#/workspace)
- **Spoken replies sound more like a person.** The voice on your computer is calmer and fuller, rests where a person would, and your manager writes what you hear the way people talk.
- **Follow an answer as it is read aloud.** The message itself is marked, comes to the middle of the chat and carries Pause and Stop, with the spoken words lit; the speaker icon beside Copy reads any answer aloud. The floating subtitle is gone. [Open Workspace](#/workspace)
- **Spoken answers are no longer cut short.** With spoken replies on, your manager now answers as fully as in writing, so you don't have to ask again.

### Fixed
- **The app runs at full speed on a Mac.** macOS treated it as background work and held back its processor and disk time, so pages, chats and Hands-free were slower than the Mac is.
- **The app no longer pauses while a long chat is open.** Clicks, keys and live pages could wait up to a second, several times a minute, because the whole history was added up again every second.
- In a manager chat the floating companion face moves out of the way of links, buttons, your messages and the lines under them.
- Hands-free on your Mac tells your agent that a window looks the same only when nothing in its picture changed, and it waits for a menu it just chose from to close before it looks again.
- Hands-free on your Mac no longer reports things nobody checked, and a job stops by itself when nobody asks about it for a minute. A job also no longer takes what was already in the window for its own work.
- Hands-free keeps to the window it was shown, from the first step of an answer to the last. When another program comes to the front in between, it stops and looks again; before, text could be typed into that program.
- **A manager's check of a report counts in very long chats too.** It was asked for the same check again at every turn, because the app stopped reading before the end of the chat.
- Words you say after half a minute of silence are heard completely again, in a voice conversation and when you call your manager.
- **The read-aloud button is always there.** It no longer shows up late after you open a chat, also when the app is busy or restarting.
- **Long sentences are no longer skipped when an answer is read aloud.** With this computer's own voice, any sentence of more than about nine seconds was silently left out; now every sentence and every table row is read.
- Replies read aloud now come out where you sit: an open dashboard page always reads them, also right after a reload or while it is hidden, and this Mac speaks by itself only when no page is open. While you watch this Mac's screen from another computer, a dashboard open elsewhere reads them; if there is none and that computer is linked to this one, they play there by themselves, with nothing to open or set.
- Words you speak are no longer lost when they cannot be sent. After a call they go by themselves once the dashboard is back; words dictated on another page stand in that chat's message box when you open it. The reason is told in your language.

## [3.39.0] - 2027-01-01

### Added
- **Choose how much agents ask you.** On [Mouse & keyboard](#/desktop), pick whether they ask before risky things only, also before unknown things, or never, and each question now says what the press leads to. Choosing "Nothing" on the Mac itself takes one click on a card there, so no agent can switch the questions off.
- **Agents can close windows you asked them to close.** When a step on [Mouse & keyboard](#/desktop) only closes a window or quits a program such as Terminal or System Settings, your manager chat can now answer that question itself, with its reason in the decision log. Every other question stays yours, and a worker that tries is refused. The question now says "Quit Terminal?" in plain words.

### Changed
- **Mouse & keyboard asks for a reason.** You are asked when a step sends, pays, deletes, posts, calls, logs out, accepts, runs something or changes your Mac, no longer because a program or a button is unknown. [Open Mouse & keyboard](#/desktop)
- **Quick things first.** The app knows how big each of your requests is and does the light ones before the hard ones, so a few minutes of work no longer wait behind hours of it. [Open My requests](#/requests)
- **A question takes you to the place it is about.** When a manager asks you to look at or try something in the dashboard, its row in Needs you has an Open button that brings you right there. [Open Needs you](#/managers/needs-you)

### Fixed
- **Mouse & keyboard works where the text keeps moving.** A shortcut in a terminal with running output or in a list of processes now goes through, instead of "The screen changed".

## [3.38.0] - 2026-12-31

### Added
- **The Telegram card is now Messages.** It shows how many unread messages WhatsApp, Mail and your other chat apps have, also those on your other Mac when the two are connected, and one click opens the app.
- **Keep working in a program from the chat.** After you had one opened, say or type the next thing, like "10 x 9" for Calculator, and it is done there instead of answered by the manager. A small sign above the message box shows which program it is; × ends it. <!-- highlight -->
- **It checks its own work on your screen.** After the steps of an order, the quick agent looks at the screen again, compares it with what you asked, and tries another way when something went wrong, before it says it is done.
- **Drag a terminal to its own window and back.** In the project page's Terminal tab, drag a terminal's tab onto the chat or out of the browser window to open it in its own window there; drag that window's top bar onto the panel to put it back where you want it. [Open Projects](#/workspace)
- **See several terminals at once.** In the project page's Terminal tab, press the split button next to New and choose Split right or Split down (or right-click a terminal, or use the keys shown there), or drag a tab to the side or below another terminal; drag the bar between them to resize. It is all in the same place after a reload, and running programs keep going. [Open Projects](#/workspace)
- **Overview has a Terminal card.** It shows the last lines and the state of the busy terminal, with one button to go to it.
- **Give a terminal its own window.** In the project page's Terminal tab, press the button next to the split button (or right-click a terminal, or press Alt+Shift+O) to move the terminal to its own browser window, and bring it back from either side; its program keeps running all the time. [Open Projects](#/workspace)

### Changed
- **Mouse & keyboard asks you less often.** In the Mac's own programs, such as Grapher, an agent now presses a button without a name, types into a drawing or formula area, presses Enter, and looks around in Activity Monitor, System Settings and Disk Utility without a question. Deleting, sending, paying, logging in and ending a program still ask.
- **The dashboard opens a little faster.** Text that only other pages show is now loaded when you open them.

### Fixed
- **The floating avatar stays out of the way.** It no longer lies on a maximized terminal's text, on confirmation boxes, or on the small buttons of the Overview in a narrow window.
- **Agents clean up their test windows in TextEdit.** The empty window that opens when an agent starts TextEdit is now closed again with the agent's text, and the "save?" question is taken back when a window stays. If the window may hold text of yours, it stays.
- **Agents also close their test window when TextEdit was already open.** The empty window that appears when an agent brings a running TextEdit without windows to the front is now closed again with the agent's text.
- **Agents can type into programs that read the keys themselves.** In Calculator only the first character of a typed text arrived. Text now goes out one letter at a time, as from a keyboard.
- **Mouse & keyboard keeps working after an update.** When a new version is installed while the dashboard is running, it no longer stops with "The Mouse & keyboard helper did not answer" until you restart the dashboard.
- **A terminal that prints without end no longer cuts the dashboard off.** The page skips what it cannot draw in time and shows the newest output, and one Ctrl+C stops the command.
- **A terminal shown in two places keeps one size.** The place you are using decides it, and opening a terminal again no longer types anything into the running program.
- **The Conversation button stays in place.** It no longer moves under your pointer while the page opens, so your click does not switch voice replies on by mistake.
- **"Interrupt by talking" now works during a conversation.** Turning it on or off counts from the next spoken reply, so you no longer have to end the conversation and start it again.
- **A spoken conversation hears itself less.** The microphone now stays open from start to end, so the replies from your loudspeaker are taken for your words less often. A quiet voice is made louder in your turn.
- **Coughs are no longer sent as words.** In the spoken conversation, coughs, laughs and notification sounds are no longer sent as "Terima kasih". Saying only "thank you" gets no answer unless you press Send now.

## [3.37.0] - 2026-12-31

### Added
- **Keys for voice and the message box.** Dictate, talk and attach files from the keyboard, change any shortcut, and find it in search. [Open Shortcuts](#/shortcuts)
- **Voice keys outside the dashboard, first version (Mac).** Add Control to a voice key, such as ⌃⌥V, to dictate or talk while another app is in front. A small sign shows when the microphone is on. If a key stays silent in one of your apps, tell us through Feedback. [Open Shortcuts](#/shortcuts)

### Changed
- Agents ask you less: small projects run their tests without a question, clicks in your own app on this computer are no longer held for a yes, and the manager decides matters of taste and tells you what it chose.
- **Mouse & keyboard.** Agents work in the tab or window that is already open, and close the ones they opened when they are done.
- **Mouse & keyboard closes what an agent opened.** Windows and tabs you may have used, or that hold typed text, stay open and are named. Programs keep running.
- Small notices now always appear in the top right corner under the header, in one calm card with a small icon for their kind. Cards for messages from other devices look the same and speak your language.
- **The spoken reply notice says who speaks.** It shows the manager's name and the sentence, has an Open chat button, and stays away when you already see the reply.
- **A request from another device is clear at a glance.** Its card has two buttons (Do it or Open, and Decline), shows a file as name and size, and the question about background notifications is asked once, on its own.
- **Agents work without asking by default.** New installs, and installs where you never picked a permission mode, now start in Dangerously skip permissions; a mode you picked stays, and you can change it any time. [Open Protection](#/settings/protection)
- Managers speak with voice **F2** unless you picked another one in Settings › Voice.
- **A voice conversation tells your voice from another one.** The words of a friend or a TV usually wait under "Heard, not sent", where one tap still sends them, and a reply they talk over soon goes on. You can interrupt that reply yourself while the TV is on, and nothing about your voice is kept.
- **A running voice conversation always shows.** With the companion minimized or off, a small sign in the header says what the conversation is doing and ends it with one click, on every page. Words that were heard but not sent can now be read in full and dismissed, and the subtitle goes away soon after you stop a reply.

### Fixed
- **Closing a file tab right after typing saves it and closes it.** You are asked about losing your edits only when they could not be saved. Save tries again after a failed save.
- **Mouse & keyboard on macOS handles two everyday tasks.** It can choose from a list on a Chrome page, and it sets volume and brightness and plays or pauses in Control Centre without asking you.
- **A new install no longer says it was updated.** The "Updated to" box first appears after a real update.
- **A file opens at once in the Workspace panel.** Over a slow connection its text can be read in a fraction of a second instead of several: it shows while the editor is still loading, and the editor is no longer downloaded again on every visit.
- **In a voice conversation your words are sent once, and only when they are meant for the manager.** Words "Heard, not sent" no longer go out twice when you repeat them and tap Send, stay while you are still speaking, and are kept back when another voice order or your other device was in the way; if a late Send fails, you now see why.
- **No voice button twice.** On a wide screen the arrow beside the microphone is gone; a phone shows the buttons themselves and keeps the arrow for when two choices share it.
- **A voice conversation no longer sends what you say to someone else.** When you talk to a friend, take a call or a TV runs, the words stay for 12 seconds as "Heard, not sent"; tap Send, or say "kirim" or "send it", if they were for the manager after all.
- **The local voice now reads numbers, times, money and shortcuts as words, in Indonesian and English.** Versions, units, signs and short forms no longer come out garbled or go missing.
- **A spoken reply no longer ends because someone else talks.** In a voice conversation, a friend, a ringtone or the TV only pauses the reply, and it goes on by itself unless you said something to the manager; say just "stop" to stop it and keep talking.
- Spoken replies are read in the language they are written in, sentence by sentence; numbers and times in an **Indonesian reply** no longer come out in English.
- **Spoken replies no longer stop in the middle of a sentence when the connection hangs for some seconds.**
- **A ringtone is no longer taken for "Terima kasih.", and a short "Ya." is heard.** In a voice conversation, a ringtone or notification sound sends nothing and leaves nothing on screen, and a very short answer such as "Ya." or "Sampai mana?" is no longer lost.

## [3.36.0] - 2026-12-30

### Added
- **One command checks a whole page.** `claude-manager browser qc <url>` looks at a page on a phone, a tablet and a desktop, in light and dark, names what is broken and saves one small picture of all views. When something looks wrong on the narrow screen, it opens the address again as a real phone and tells you only what a phone shows. The check runs in a browser of its own, so your open ones stay as they are, and it stops at once when you take over. Your agents use it when they check a design. [Open Browser](#/browser) <!-- highlight -->
- **Mouse & keyboard.** Agents can now use the apps on your Mac as you do: fill in forms, click small buttons, drag, draw, choose and save files, read long documents whole, and reach the menu bar, the Dock, notifications and Spotlight. They can work in a window behind yours while you go on with your own mouse, and the page shows you what they do. You are asked before anything risky, such as a payment, a message, a file that leaves your Mac or a script that is opened; password managers are never touched, and there is a Stop button. It is off until you turn it on. [Open Mouse & keyboard](#/desktop) <!-- highlight -->
- **Icons that move.** Every icon in the dashboard makes one short movement when you point at its button, tap it or reach it with the keyboard: a bell rings, a bin lifts its lid, a tick grows to its full length. If your device asks for less motion, they stay still. [Open Overview](#/)
- **Live words on your own computer.** When your own computer listens for you, the words appear while you speak, written by it, free and without internet.
- **Edit pictures from the preview.** Open any picture and press Edit to crop it, write on it or draw on it, then copy it, download it or put it in your message.
- **Thinking again instead of patching.** When a request goes round in circles, the manager stops, looks for new ways on the internet and tries another one; the request shows what it found and how each try went.
- **One click to update.** When a new version is out, one big window asks you to update or leave it for later, says plainly if it did not work, and you can go back to the previous version. [Open Settings](#/settings) <!-- highlight -->
- **Go back after an update.** The version you had before an update is now kept: if the new one does not suit you, `claude-manager update --back` goes back to it, and the one you left is not offered again. A version that does not work on your computer, or that keeps stopping, goes back by itself and is not offered again either.
- **Say it, and your Mac does it.** In a conversation, say "open Safari and make a new tab" and the first step runs about a second and a half after you stop talking; you see every step and can say "stop". While the manager is busy, a short question such as "what are you doing?" is answered aloud at once. What needs thinking still goes to the manager. [Open Mouse & keyboard](#/desktop) <!-- highlight -->
- **Voice on your own computer.** claude-manager now listens and speaks by itself, free and without a key. It fetches its files the first time you need them. What you say and hear stays on this computer.

### Changed
- **A lighter browser for your agents.** A browser without a window now starts without extensions and background services: about a fifth less memory and half the processor time while idle, and pages look the same. [Open Browser](#/browser)
- **Pictures in Ideas.** Where an idea's text mentions a picture, you now see a small button that opens it, as in the chat.
- **One command does it all.** The install command now also updates and repairs, installs Claude Code when it is missing, starts the background service and opens the dashboard.
- **Heard in your computer's language.** If you never told claude-manager your language, dictation now listens in the one your computer is set to. A language this computer can't speak no longer pauses spoken updates. [Open Voice](#/settings/voice)
- **One voice control at a time.** In the chat box only what is running now is lit, and a conversation shows its End button alone. [Open the chat](#/workspace)
- **Breaking:** **Voice uses only your own computer.** OpenAI, OpenRouter and your own speech server no longer listen or speak for claude-manager, and their voice settings are ignored. Keys you saved for them are kept, unused, until you press Remove on the Voice page. Chat models are not affected. [Open Voice](#/settings/voice)
- **Spoken replies flow as one report.** The long silence between sentences is gone, and headings, table rows and plain words in backticks are read too. [Open Voice](#/settings/voice)

### Fixed
- **Helpers no longer use each other's browser by mistake.** With several browsers open, a command that doesn't say which one is refused and names them; before, it silently took the newest, which could be another helper's.
- **Dictation starts at once.** The microphone opens the moment you press it, your first word is kept also over a slow connection, and after Stop the text no longer waits for a live line that is late. [Open Voice settings](#/settings/voice)
- **Doctor works right after install.** `doctor` run right after `install` no longer reports that Claude Code is missing while the background service is still looking for it.
- **The background service stays responsive.** Opening several pages while many tasks change no longer slows it down.
- **Chats keep running when the background service stalls.** If it stops answering and is replaced or restarted, your chats and their helpers carry on where they were instead of being stopped. Stopping it now also works while it does not answer.
- **Remotes tab.** The Remotes tab under Devices is always there, also on a new computer that has no remote yet. [Open Remotes](#/remotes)
- **Spoken replies are heard in Safari.** Replies that arrive while you wait now play, and one your browser holds back after a reload plays at your next click. With several pages open, a reply is read aloud once, and when that page closes or loses its connection another open page goes on with the rest. [Open Voice](#/settings/voice)
- **With voice replies on, everything a manager writes to you is read aloud to its end**, also in the middle of long work, and it stops only when you write to it, press Stop, interrupt it or turn voice replies off.
- **Everything a manager tells you now arrives.** Longer answers it wrote in the middle of its work went missing; now they show in the chat, stay after a reload and can be found in search.

## [3.35.0] - 2026-12-28

### Added
- Slash commands work in the message box: type `/` to see them all with what they do, for example `/effort high`, `/model`, `/plan`, `/rename` or `/tasks`; one that cannot work here says why.
- Choose how hard Claude thinks right in the message box: the new Effort button next to the model (on a phone, under Options, whose button then shows the level you picked).
- Talk about an idea you saved but never sent and your manager can find and understand it, without taking it as an order.
- **Your manager no longer stops silently with work left.** When it finishes something while other open work is still its turn, it is reminded once which items, so it takes the next one, closes it, puts it off or asks you.

### Changed
- **Ask about something that waits for you in the message box.** Press Ask on it and it stands above the box of its chat, with three ready questions and room for your own words. **Ask more** under the answer keeps the topic. [Open Needs you](#/managers/needs-you)
- **A request that asks for several things is closed only when each one has an answer: done, dropped with a reason, or moved to another task.**
- **No speech server is built in any more.** Your speech key goes only to an address you saved yourself; an address you already saved works as before.
- **No open request drops out of sight.** Every open task now says whose turn it is, and a full list no longer pushes old work out. Every open item also stays in view after a chat is condensed. Your manager can also look up at any moment what is still open.
- **The Reminders card only lists reminders.** To add one, ask your manager or use the [Reminders page](#/reminders).
- **See at a glance which request a part of a report is about.** Its full title now stands in small text under the short name.
- **A closed request no longer leaves steps behind.** Steps waiting for review and its documents close with it in one move that Undo takes back, and it is not closed while other steps are still unfinished.
- **Your requests say more about where each one stands.** You get how many of your wishes are done, its place in line, the answers to your questions and the other open work. A closed one says whether it was done or dropped, and why, and your own words always show. [Open requests](#/requests)
- **Screenshots you paste in the chat upload much faster.** A lighter copy with the same width and height is sent.

### Fixed
- **The buttons under an answer stand in one row.** Reply and Discuss again now sit beside Copy and "Ask a bot to follow up" instead of on a second line. The time and state of your own message now share one line under it.
- **No more false "as of" time.** The small label at the bottom of a chat no longer appears after a reload just because you last opened a file hours ago.
- **Only you answer the browser's questions.** An agent can no longer answer them for you, by the dashboard or by writing the files, even with protection off; your Yes counts only for the action and site you were shown, no longer waits for a browser that is still opening, and a refused answer now says why in plain words. The question shows the full name (up to 160 characters), says your answer arrived, makes a delete a red "Yes, delete", and ignores a second tap meant for the question before. A click waiting for your Yes now also shows on the [Browser page](#/browser), in "Needs you" and in the chat's Browser card, where you press Answer or say Yes or No in the panel beside the chat, and the history says what you answered and what the app blocked, while the question and "Needs you" say which agent asks by its name. The question now stands above the live picture instead of covering it, and on a phone Close stays in one place in the live view, with Point, Record, Site permissions and End session under "…".
- A browser question now names the same asker as the Browser page, and the history of site permissions shows the full site address with its port. A browser step you were asked about no longer shows as failed, and history names the button instead of its code selector.
- **A dropped connection stays calm.** The page keeps what it shows, says "Reconnecting…" once, and is current again by itself when the connection is back.
- When changing the model fails, the message box now says why.
- **After an update on a Mac, claude-manager now waits until the dashboard is really back before it calls it restarted.** It loads it again by itself if it did not return, and says so in one sentence if it still cannot start.
- **Your manager can now put off, keep or drop any old open task, not only your requests, so nothing hangs forever.**
- **A plan or research document whose title names its request, like "Notes redesign (T-12)", now belongs to that request and closes with it, so finished work no longer leaves open documents on the board.**
- **A resumed helper moves only the task it works on.** Closed tasks no longer reopen because their helper was given something else.
- **A helper that only checks no longer finishes your task.** A task you or the manager started stays open until work is done on it, and one waiting for you is yours again when a helper changed nothing.
- **A folder opened with different capital letters is one project.** Its chats, tasks, questions, reminders and jobs stay together on a Mac instead of splitting in two, and the open work of a chat you remove goes on in another chat of the project. Two different folders with nearly the same name, such as `My App` and `my-app`, stay two projects, however you type their paths.
- **The chat stays readable beside the Files and Tasks panels.** However far you drag a panel, and when you open the projects list or make the window smaller, the chat keeps its room. The panel gets the width you chose back as soon as there is space again.
- **Plans and research no longer look like open work.** Each one now sits with the task it was written for, closes with it, and is not counted as a step.
- **A question you are asked once now shows once, even when the reply ends by asking it again in other words.**
- **The Reminders card says when there are more reminders than it shows, and finished work that waits for your answer says so.** A "+3 more" line in the card opens [Reminders](#/reminders).
- **Your manager is now reminded of all its open work, also blocked, unchecked and long-untouched items, and keeps track of this over a restart.**
- **A helper's report lists only the files it really changed. Pieces of code no longer count as files, so a new task is no longer refused as one that "already failed 2 times".**
- **Schedules are clearer.** You pick a place in one press, the whole footer message of the form shows, and while the background service is off [Scheduled jobs](#/jobs) says so, with a Start button, instead of promising a run time.
- **A helper is recorded on the task its brief is headed with; a task number inside a sentence, in a code example or from another project no longer opens a finished task.**
- **Attached pictures and files finish on a bad connection.** After a drop they carry on by themselves from where they stopped.
- **Helpers are no longer interrupted by mistake.** A tester taking pictures between clicks keeps working, and a resumed helper is timed from when it was resumed.
- **When you send a request back, everything you asked for in it is checked again before it can be closed.**

## [3.34.0] - 2026-12-27

### Added
- **Discuss again.** Press it on any message or on a row of My requests, type and send: the whole matter goes along (your order, your follow-ups and the last answer), and you see what goes before you send.
- Each manager is now a person in a round picture whose pose and ring show that it works, waits for you, is done, has failed or rests. [Open Managers](#/managers)
- Managers now have common Indonesian names instead of animal names; the old animal name still calls them. [Open name style](#/settings/general)
- Ask your manager or Central for a schedule in a chat, or use `claude-manager jobs ask "<sentence>"`; a saved draft now turns itself on once what was missing is there. [Open Schedule](#/jobs)
- A schedule made from one sentence shows its name, time, place, what it waits for and each run's full answer in Schedule. [Open Schedule](#/jobs)
- A scheduled request in your own words is now carried out on time, and the full result arrives in your Telegram.
- A tool an agent made can now run in all your projects once it was tested, another worker checked it and you said yes; say no and it stays in the project it was made in, and you can stop sharing it at any time. [Open Tools](#/tools)

### Changed
- Browsers that agents open no longer load ads and trackers, so pages are faster and use less memory; turn it off in Settings. [Open settings](#/settings/general)
- Buttons that say "Saving…", "Starting…" and the like now show a moving mark too, so you can see at a glance that they are working.
- The rest of the buttons that change their words while working (adding a sound, saving a file, plugins, notes, older items) now show the moving mark too.
- The open chat always shows its menu button, latest chats on the phone have the menu too, Delete for good sits last, and state lines on Tasks show a small picture. An archived chat leaves People too unless its manager is busy, and renaming keeps the list still.
- **Finished work opens again.** A new order sent with Discuss again about a finished request puts that request back to work instead of starting a new one.
- Discuss again now sends the manager the pictures of your own messages you quote, labelled as coming from earlier messages.
- Discuss again shows each message's pictures, its list opens over the chat on a phone, and the button on My requests says its name.
- Working agents keep their profession readable: the activity mark sits top right, clear of the tool in their hands, and faces in a row stand side by side.
- **Finished requests no longer wait for you.** The manager checks each one with proof and closes it; you are asked only when its chat is gone, or when a day went by without a check. A closed one now says how long it took.
- The dashboard's first page downloads less, so it stays quick to open.
- Things that need you, managers and remote machines now show what they are with a picture instead of a plain dot, and the project, session, task, reminder and job sections have their own icons.
- Section titles on Agents, Analytics, Browser, Budget, Divisions, Machine, Policy, Logs, Tasks and more now start with a picture, so you find a part before reading it; a disk scan or tidy-up moves while it works.
- Section headings in Settings, Memory, Central, Claude settings, Machine and agent pages now carry an icon, and each line of "Today" shows an icon for what it is about instead of a dot.
- Section headings in Inbox, People, market, tools, What's new, requests and Telegram now have their own icon, so you find each part at a glance.
- Cards, blocks and panels around the chat keep their icon and show a moving picture while they work, a closed card shows the handle to move it without hovering, and more chat steps are named in plain words.
- Running requests above the chat show the same state icon and words as My requests, saving a recording and dictation have their own marks, the memory list has icons, and small card titles are shown whole.
- The Workspace's left list gives its height to your projects: New chat sits on the Projects line, the archive is in the list's "…" menu, and Tasks and My requests are in the chat's "…" menu. [Open Workspace](#/workspace)
- The workspace cards show a small picture before states, projects, costs, times and empty notes, so you can tell them apart without reading.
- Central, contacts, reminders, sleep and the decision log show a picture before each project, computer, state and due time. [Open Central](#/central)
- In the chat and around it, a helper's state, a system note, a computer, a project and who is offline now show a small picture before the words.
- Coloured dots outside the workspace are now icons in the same colour (teams, chat context, ended chats, browsers, voice and more), so you know each at a glance.
- Ended, stopped and sleeping chats, projects and due reminders now wear the same picture wherever they show, so you know them without reading.
- Tasks, sessions, projects, agents, divisions, messages and schedules now show a picture before states, project names, priorities and models, and every page tab wears the picture of the page it opens, so you can tell them apart at a glance. [Open Tasks](#/tasks)
- The People card now shows a picture before every state and project name, so you can tell them apart at a glance. [Open Workspace](#/workspace)
- Projects now show their folder picture in the left list of the Workspace and above their chats.
- The project list, chat header, menus, terminal tabs and source links in [Workspace](#/workspace) now show a small picture before each project, branch, state and website.
- States, costs and computers on the market, settings, speech, Telegram, budget, remote, machine, browser and what's-new pages now have a picture before the words.
- Recording, dictation, voice samples and voice setup now show a moving picture of what is happening, instead of a spinner or a red dot.
- Pages, updates, connections and searches that take a while now show a moving picture of what is happening.
- Small pictures now show state at a glance on the new chat's team screen and minimized chats, and mark computers and projects in the @ menu. [Open Workspace](#/workspace)
- Trying the same schedule sentence again now leaves one unsaved row, not two, and Save, Try again and Discard stay in view under a long answer. [Open Schedule](#/jobs)
- The Overview is clearer: card titles count what is unfinished, the top sentence names requests ready for you to check, and every small card shows its grip.
- Agents you made yourself no longer look alike: a job in the name ("data-researcher", "penulis-blog") gets that job's person, every other name gets its own hair, skin, shirt and background. [Open Agents](#/agents)
- **Clearer People card.** In the Workspace, each part has a heading with an icon, and each computer and your contacts stand in their own bordered box.
- Every agent now has a coloured person as its face, with the hat, tool and sign of its job, and it moves with what the agent does: working, waiting for you, done or stuck. Faces you chose yourself keep working, and the other 20 you can pick (king, wizard, bunny and more) are people now too. [Open Agents](#/agents)
- **Helpers get instructions that fit their model.** Agents on smaller models now start from a fixed check list and check every result before they report, in every project; change an agent's model and its instructions follow. [Open Agents](#/agents)
- The schedule list now has the fix on the row itself: "Link Telegram", "Sign in" or "Try again" in one tap, with the time a run failed and names instead of internal ids; on a phone, a schedule's page shows one main button and a menu. [Open Schedule](#/jobs)
- "New job" now opens one text box: write what you want and when, check the card, press "Try it now" to see the real answer, then Save. Changing a saved job uses the same card, and the empty Schedule page starts with the box. [Open Schedule](#/jobs)
- The bar at the bottom says only "Running" while all is well and names the sync when it needs attention, and your projects keep more of the Workspace's left list while the chat history is open. [Open Workspace](#/workspace)
- On wide screens, a thin bar at the bottom now shows the Claude connection, chat history, updates, What's new and system status; the chat history starts closed, and the address this dashboard is open on is in the system status.
- Every work step in a chat now has an icon and plain words for what it is, and the icon moves while the step runs.
- The coloured dot before a request is now a coloured picture of what it is about, and dots for groups, tags, online contacts, connected projects and request history are pictures too.
- Chats listed under a project in the left list now have a ⋮ menu: rename, pin, mark unread, move, archive, delete and more.
- The Overview beside the chat shows "My requests" and "Tasks" as two separate cards, each with its own search, menu, place and Hide.
- A site that wants to send notifications, know the location or read the clipboard in an agent's browser is told no by itself, so you no longer get a message about it. Camera and microphone still ask you.

### Fixed
- A schedule no longer asks for a project: it starts as "No project", and a project you never named is not picked for you. [Open Schedule](#/jobs)
- Opening a web page in the built-in browser is done as soon as the page can be used, even while its ads are still loading.
- Every card in the Overview has its grip: drag any card and it stays where you drop it.
- **On a phone the writing box stays in sight.** In a chat with much above it, the box and the bottom bar are no longer pushed off the screen, and "Discuss again" keeps one name after you send.
- The "Discuss again" list now opens over the chat on wide screens too, at its newest message, and closes with Esc or a click outside, so the writing box and Send stay put.
- On a phone, the writing box stays on screen while the "Discuss again" list is open, with each message taking less room.
- "Discuss again" is steadier: very long messages no longer freeze the app, a thank-you or a question leaves finished work closed, and your message stays on screen while the earlier ones are being read.
- In chat, a step that failed stays marked after you reopen the chat, and a reopened to-do update shows its real item count.
- **Finished requests stay finished.** A late follow-up from a helper that changed nothing no longer puts a done request back on your list to check.
- Opening something that waits on you lands on the reply that really discussed it, and the small buttons around it are tidier.
- Managers are now drawn as the same kind of person everywhere, including Central above your projects, and a resting manager is easier to see. [Open Workspace](#/workspace)
- A manager's name now starts with a capital everywhere you read it, such as "Surya".
- A manager's name now reaches only that manager: part of a name or an unclear one is refused with the likely addresses, everyday words no longer reach into another project, and new names avoid yours and your contacts'.
- Opening something in Needs you now brings you to the message that talked about it, even an old one, instead of the end of the chat.
- A scheduled run or a helper can no longer make or change your schedules, a one-time request for a time that has passed is now refused, two times on one date become one run and the app says which, and privacy mode hides the results of your scheduled requests. [Open Schedule](#/jobs)
- A one-sentence schedule now finds your Claude even when it is not on the system path, and a failed try says why in your language.
- **Tasks say who checks finished work.** On the Tasks page, each finished job now shows whether it is ready for your check or the manager checks it.
- **Helpers no longer start on vague instructions.** A manager that hands a smaller model a job without the goal, the files, the expected results or the check is told what is missing first, in every project.

## [3.33.0] - 2026-12-26

### Added
- A new Critic agent looks at finished work (a screen, a report, a document, a plan) the way you would and sends it back before you have to. [Open Agents](#/agents)
- The critic learns across projects: when it misses something or wrongly sends work back, the rule it learns is used in every project, and its page shows its track record and what it has learned.
- Rest your cursor on a link, source, file, request or helper in a chat to see a small card saying what it is.
- Each request now has one live card in the chat, under your message that started it; later messages about it say "Added to" and lead to the card.
- A manager can show you two to four designs side by side in the chat; one click on a picture picks it, and the card folds with a moment to change your mind.
- A proof picture shared without an earlier one now finds the earlier screenshot of the same page, or your own attached picture, by itself, and can show only the part that changed.
- **Proof in the chat.** A manager can show finished work as before and after pictures side by side (one above the other on a phone), or a video, on one card that is still there days later. Tap a picture to zoom.
- Pictures and videos a manager names in a report are now kept with the request they belong to, so its history shows the proof without anyone saving it by hand.
- A task and a request now keep the before and after pictures that were shared for them, in a Proof section of their details.
- Answer a result right under it in a report: Done, Not right yet with what is wrong, or Put off, each with Undo.

### Changed
- **Activity reads at a glance.** It says what is new since you last looked, shows one line per event, and folds repeats into one row you can open. [Open Activity](#/logs)
- Agents has one "Add agent" button for a new agent, the market, a plugin or an agent file. [Open Agents](#/agents)
- Agents says in one sentence how many are on your team, how many worked this week and who cost the most; cards are quieter. [Open Agents](#/agents)
- Approval cards now share one heading, an action that cannot be undone is no longer the bright main button, and the Workspace board, project list, banners and new chat drop their decorative frames.
- An approval now says the worst step first, including stopped compose services and their deleted data, and says when a step cannot be summed up.
- Dragging a project card on the Workspace board now shows where it will land and keeps it there, with Undo; Alt+arrows move it too.
- A project's brain page shows the sections with notes first and the empty ones on one line; pick a word there to write the first note.
- **One click enlarges a browser picture.** Click the small live picture to see it large and click the large picture to close it; the Stop icon beside it is now a filled square.
- A deleted browser profile now goes to the Trash with its saved logins and can be restored for 7 days from [Open Machine](#/machine).
- The cards in the Workspace's right panel and in the chat are easier on the eyes: a soft change of background tells them apart instead of borders and lines.
- Calmer chat notices, Tasks, My requests and Work: soft backgrounds instead of outlines, and a request waiting for you stands out in amber. [Open Tasks](#/tasks)
- **Calmer chips and tabs.** Filter chips, voice provider tabs and the timeline are told apart by a soft background instead of outlines, and a plugin list that fails to load now offers Retry.
- Overview, Projects, Agents, Browser, Machine, Notes, Reminders, Jobs and Inbox look calmer: cards and lists are told apart by a soft background instead of outlines.
- Settings, Claude, team, Sessions, Remotes, Devices, Files, Activity, Timeline, Recording and Feedback pages now tell cards and rows apart by background instead of outlines, like the rest of the dashboard.
- Calmer screens: project groups, the report card, notes and the selected chat are now told apart by soft backgrounds instead of frames and coloured lines. In the project list, a busy, waiting or stopped project now shows a clear coloured icon, group headers stand on their own band, and project names get more room. Paused work has its own amber pause icon, a closed group counts what is waiting and working inside, and unread chats show as a number.
- The cards beside the chat now keep what they showed when you change page or reload, and only what changed is updated. [Open the chat](#/workspace)
- Central now opens on "Today": what waits for you over all projects first, then what runs and the news, each said once. [Open Central](#/central)
- Coming back to the chat from another page now shows it at once, as you left it: your place, the open card, and the text you were typing. [Open the chat](#/workspace)
- Every report, answer and message of yours in the chat now shows when it came out and how long ago, and repeated "not double-checked" notes read as one.
- **A file named in a chat shows right there.** Its picture or preview sits where it is mentioned, and the name opens it on any device, phone included. [Open Workspace](#/workspace)
- **Pictures in a chat message sit side by side.** Two or three pictures share one row, so a before and after compare at a glance (one above the other on a phone); click one to enlarge and zoom. [Open Workspace](#/workspace)
- **Shorter Claude Code version card.** Version, auto-updates and the last check are on one line, with quiet buttons under it. [Open Claude Code](#/settings/claude-code)
- The critic and the tester now judge screens with data as rough as yours (attached pictures, long text, deleted items), and nothing you attached may be missing from a screen.
- A division's page leaves out tiles that read zero and says "No work in 30 days" when that is so. [Open Divisions](#/divisions)
- On Bot faces, clicking a face lists your agents: pick one and it wears that face, with Undo. [Open Bot faces](#/faces)
- The dashboard downloads less when first opened; the picture editor, request details and recorder follow right after.
- With nobody to write to yet, New message in the Inbox takes you to connect someone instead of opening an empty box. [Open Inbox](#/inbox)
- Learning says in one sentence whether your manager is getting better, with the numbers under Details. [Open Memory](#/memory)
- **Each recent request keeps track of itself in its chat.** Who is on it, since when, and the newest proof are read for its live card.
- **A live card for each request.** Under your message in the chat you see who is on it, since when, what waits for you and the result.
- Live sessions and a session's page now say in one plain sentence what is going on. [Open Live sessions](#/live)
- **Managers says what each one is doing.** Every row has one plain sentence, such as waiting for your answer (with an Answer button), how far the work is, or what comes next. [Open Managers](#/managers)
- Memory opens on the project you worked in last, with the explanation behind "What is this?". [Open Memory](#/memory)
- **Models in plain words.** See who runs on which model, and start chats in your last project as your manager with one button and Undo. [Open Models](#/settings/models)
- With only the Default team, Divisions shows one "New division" card instead of a large empty block. [Open Divisions](#/divisions)
- Notes opens your last note at once on a wide screen and names each project in plain words. [Open Notes](#/notes)
- Every time in the dashboard now reads the same way, on a 24-hour clock (18:28), instead of a mix of 24-hour and AM/PM.
- Numbers at the top of pages now use one compact tile, and where there is nothing to count you read a short sentence instead of a row of zeros.
- Drop-down lists and filter buttons now look the same across the dashboard.
- Every page now has one calm header with a single row of tabs, so what you came for starts higher; [Open Live sessions](#/live) and Work overview are tabs of Team.
- Machine and Browser say how things are in the same way, and their tabs and pick lists look like the ones on other pages.
- The Overview beside the chat now shows what has news as wide blocks and everything quiet as small tiles with one fact each, readable even in a narrow column; its headline says when a reminder is due or a task is stuck, it shows the open chat's question briefly with a way to it, and a card can be hidden from its ⋯ menu with Undo.
- The People card lists your managers first, then talks with people and between managers, and marks a name that is no longer here.
- Choosing between pictures in the chat is clearer: every tile says Choose, nothing covers the options any more, and Needs you leads you to the pictures.
- **Pictures say what they show.** Pictures under a reply carry a title and a short explanation instead of a file name; name, size and path are in the ... menu.
- Many dashboard lists and new scheduled job notices now show names (managers, chats, scheduled jobs, projects) instead of ids, and each background notice is one sentence with one button.
- A project's list of scheduled jobs now names each job as a title, like the other job lists.
- **Project list is easier to read.** Each group is its own box, projects are separated by a line, chats hang under their project, only what you are in is highlighted, and Central says what it is for.
- The spend tile on Projects also says what hidden temporary folders cost, and pressing it shows them; cache hit is coloured only when it is low. [Open Projects](#/projects)
- Before and after pictures of finished work are large enough to read, also phone screens on a phone, and each says when it was taken.
- Protection now says your current choice in one line, keeps the other choices short, and offers a Set up button when claude-manager is not set up. [Open Protection](#/settings/protection)
- Question cards are tidier: Send answer sits beside your own-answer field, and on phones a chat notice keeps its close button at the top right.
- Reloading the dashboard, or updating it, now shows most lists on the page again at once instead of grey blocks, at the place you had scrolled to, and the open chat with its last messages where you were reading, or the new-chat box with its team; a quiet "as of 14:02" appears only when what you see is old or the dashboard is offline. [Open the dashboard](#/)
- **Pick a remote instead of typing it.** "Add a remote" lists the machines named in your SSH config; press one to test the connection. [Open Remotes](#/remotes)
- The numbers on top of Remotes now filter the list when clicked, and empty trouble counts are left out. [Open Remotes](#/remotes)
- Reports in the chat read as separate blocks: the summary on top, then one block per request with its name, how it stands now and Reply, and technical detail small at the foot.
- Reports, live request cards and request rows are tidier: every report block has Reply, cards say things once, long names show on phones, and a few words are plainer.
- In the chat, a request's name over a report or note is now a button: one click opens its details right there, also for finished ones.
- My requests shows up to three of your attached pictures on each row, large enough to recognise, click one to enlarge it; the row's buttons stay on one line. [Open My requests](#/requests)
- **My requests reads like Tasks.** Search and List or Timeline share one row, the times line up, and a request nobody was told about now says so and can be given to a manager, or start one, right there. [Open My requests](#/requests)
- In the Timeline of My requests, a click opens the request in the same window as the list, with Previous, Next and Ask; nothing stretches. [Open My requests](#/requests)
- A click on a request in "My requests" opens its details in a window, and "Not right yet" asks what is wrong and tells the manager.
- The Results card now lists what the manager showed you, with readable titles (a picture is named by the words next to it); your own pictures and other files sit under From you and Other.
- Every role has a face and a readable name, like "General helper", with its raw name beside it. [Open Roles](#/roles)
- **Scheduled jobs say how each one stands.** Every job has one sentence about its state and what comes next, with Resume, Run now or Open right on the row, and Undo after Pause or Resume where it puts things back. [Open Scheduled jobs](#/jobs)
- **Sign-in no longer covers the first screen.** When Claude is signed out, the steps show above the message box and what you typed stays there. [Open Workspace](#/workspace)
- The [Browser page](#/browser) now opens a page from one field, shows where your browsers stopped with pictures, and clears leftover profiles in one press with Undo.
- The Machine page now says whether your computer is fine, lists what is worth doing with one button each, and can tidy leftovers with Undo: [Open Machine](#/machine).
- **Sources in one chip.** Several source links at the end of a sentence in a reply are now one small chip that opens the full list.
- Request and task rows now start with a coloured state icon instead of a side line: work in progress turns, what waits for you nudges, and the filter buttons show the same icons.
- A chat that stopped mid-step now says so in plain words, and question cards stack neatly in narrow columns.
- The arrow on a request above the chat now takes you to its card in the chat and opens its steps there. [Open Workspace](#/workspace)
- In the Workspace, a click on a task opens its details in a window over the page you are on; "Open in Tasks" in that window still leads to the Tasks page. The window looks and speaks like a request's window ("Done" and "Not right yet"), and asks nothing of you while the manager is still checking. A request's words appear once, and technical notes wait under "Details".
- **Every task says where it stands.** Open a task to read it in one sentence, with the button that moves it on; give a waiting task to a manager in one press, and an empty Backlog no longer takes a whole column. [Open Tasks](#/tasks) <!-- highlight -->
- Telegram in the Inbox shows the message box only once it is linked; until then one button sets it up. [Open Telegram](#/inbox?c=telegram)
- Reports, events and states across the dashboard now say when they happened and how long ago, including how old an outdated card is.
- **Tools says how many match.** While you search or filter, each group shows "8 of 12", and an empty New tile is left out. [Open Tools](#/tools)
- Usage and Budget now say whether today's spend is fine, who used the most and what is worth doing. [Open Usage](#/analytics)
- The line at the bottom of a chat now lists each helper by its task first, then who is on it, the step and the time, and opens its live view in the Workspace.
- What's new now says what changed since your last visit, shows highlights first and folds the rest, and opening it counts as seen. [Open What's new](#/whatsnew)
- Overview widget cards now stand out from the page, with a header band clearly separate from the body, also on the dark theme.
- The Workspace board now opens on Status: which project waits for you, which is working and what it is doing, and what to open first. Tags are one click away.

### Fixed
- Activity, Usage and What's new say what is true: an unanswered or manager-answered question no longer reads as yours, a used-up weekly limit is named, costs are grouped by your local day, and only the All tab marks Activity as seen. [Open Usage](#/analytics)
- A chat you come back to after it was out of sight or offline now fills in the turns you missed, without anything on screen blinking or jumping; if that takes more than a second, open approvals wait until they are checked and "working" is no longer shown, nor "finished" or Retry for what may still run.
- The daily pages say what is true: an older time shows its day, a task you hand over reads "Given to", Try again reloads what failed, and privacy mode also hides folders in a blocked task's reason. [Open Tasks](#/tasks)
- The red error line no longer stays over a chat that runs again after Resume; the restart stays noted in the chat.
- Memory, Central, Inbox and the work overview no longer say "nothing" or "idle" about what they have not read yet, Central's chat retries by itself, and a failed Inbox or overview read is explained in plain words.
- Notes and Inbox show what they showed before the moment you come back to them, instead of loading again from empty.
- Tasks, My requests and Work show their last content at once when you come back to them or reload, instead of turning empty; Central, Managers, Budget, Remotes and the global memory do so when you come back to them. [Open Tasks](#/tasks)
- **Add a market is on the first screen of a phone.** On Hire the sample cards are smaller there, and on a computer the button has a normal width. [Open Hire](#/market)
- Feedback in the Inbox, chat details, a session from outside, running shells and the apps on the Machine page show what they last had when you come back, and their buttons wait for the fresh read.
- The "Link previews" setting can now only be changed by you, and browser screenshots are a little quicker.
- [Open Live sessions](#/live) says plainly when a session's memory is nearly full, under the title on phones, and no longer repeats the session count below a short list.
- [Open Live sessions](#/live) shows just the empty message when nothing is running, and a session's summary no longer ends a quote with a double full stop.
- The dashboard you are running is no longer counted as a leftover or suggested for stopping on the [Machine page](#/machine).
- On [Managers](#/managers), everything counted under "Needs you" is now listed there with its reason and its button, such as Resume.
- Coming back to the Managers page no longer says there are no managers when the list was just there.
- Words you typed in a note are still there when you come back, also when the note changed somewhere else meanwhile: you choose which version to keep.
- Small notices now show at the bottom right (along the bottom on phones) instead of over page titles and buttons; summary figures and the notices over the message box line up, and the Activity search hint is no longer cut off.
- Old or short addresses such as `#/budget`, `#/protection` and `#/models` now open the right Settings page. [Open Budget](#/settings/budget)
- When a request closes, the steps of it that waited on you close too, Undo brings them back, and "Needs you" lists each matter once; tell the manager there that something is settled and it closes that item.
- Beside a chat, something listed under "Needs you" now has its buttons there only; its row in "My work" links up to it instead of repeating them.
- The People card lists the same managers as your project list, each with its chat title; a click shows where the chat lives, no chat is lost when its folder is spelled another way, and two managers that stopped by themselves no longer wait for you. [Open Workspace](#/workspace)
- On a phone, role names on the Roles page show whole, the spend change and the daily cost title no longer break oddly, and Activity says in words when the Claude Code version could not be read. [Open Roles](#/roles)
- After the server restarts, the chat page now recovers by itself and says in plain words what it could not read.
- **Request cards are back.** The Workspace shows your request cards again, and one detail that cannot be read no longer hides them all. [Open Workspace](#/workspace)
- A request your manager is still checking now says so and counts as working, not as yours to check. [Open My requests](#/requests)
- Pictures you attached to a request now show in its window and its task window; click one to open it large. [Open My requests](#/requests)
- **What you asked last is on top.** My requests now starts with **Newest**, the three you wrote about last, and shows a message as soon as you send it. [Open My requests](#/requests)
- A resumed chat no longer asks you to resume it again, and labels on Managers, Reminders and the top bar now say what is really there ([Open Managers](#/managers)).
- A broken-off answer stays visible on its chat, a note that fails to load offers Try again, search keeps what you type while it opens, and a note you are adding in Memory is not lost on refresh.
- Search shows each page's own icon, Activity says a request was closed because its chat stopped instead of refused, and a floating note that fails to load offers Try again.
- When the app's background service is stopped, Central, Activity and Notes now say so once, with one button to start it, and Activity no longer says "All quiet" when it could not check. [Open Central](#/central)
- **Set-up button says what it does.** On Protection it now reads "Show the set-up command" instead of promising to set up by itself. [Open Protection](#/settings/protection)
- **Moves are kept through a restart.** A card or project you move while the dashboard restarts stays where you put it and is saved by itself.
- **Clearer stopped times and job names.** A stopped or paused manager says the day when it was not today, and job names start with a capital in the job panel and in search. [Open Schedule](#/jobs)
- A finished task that is not yours to check now says the manager is checking it, in its details as on its row, instead of "Ready for your check".
- Opening one of your requests from a task link no longer freezes the page.
- **New task always has a way forward.** With no project open it says so and takes you to open one, and temporary folders are offered when they are all you have. [Open Tasks](#/tasks)
- When something waits for you to try or check it, answer in one click with "It's done" or "Not yet" (words optional, with Undo), in "Needs you" and in My requests.
- Home and the page header no longer say no bots are working or managers are idle before that has been checked.
- What's new now shows every sentence whole, with its links where they were written, and the Usage page no longer scrolls sideways on a phone.
- Coming back to a chat from another page no longer shows everyone as free for a moment while someone is working: it keeps what it showed until the chat is read again, and after a reload it says Not checked yet instead of claiming anyone is free. [Open the chat](#/workspace)

## [3.32.0] - 2026-12-25

### Added
- **Ground work for smarter cards.** The app now knows how long each request and task has not moved, and can close finished work you accept as done.
- Across lists, cards and headers you see the same activity pictures: working, waiting for you, failed, paused or asleep.
- **Each activity has its own picture.** Across the workspace (project list, Working now, helpers, plan, journey, minimized chats) you see at a glance what is working, waiting for you or failed. [Open Workspace](#/workspace)
- In a chat you see at a glance what the robot is doing: each activity has its own moving picture, and one line at the end says what it does and for how long.
- **Activity names each manager the way you know it.** Its tabs are in your language, and it shows the checks of whether a model can read pictures. [Open Activity](#/logs)
- **See what was done without asking.** When an answer deleted files, installed something or published your work without asking you, one line under it says so; click it for the commands.
- **Ask about a part of an answer.** Select some text in a chat and choose Ask about this; your question shows the part you quoted, and a click on it goes back to that place.
- **Ask about a request.** Each request in the progress panel above the chat has an Ask button (on phones, in its details), with one-click questions above the message box.
- **Ask on the side.** While a manager works, ask a quick question about the chat without stopping it. The answer shows in its own panel, with what it cost, and never enters the chat.
- **You see when you asked it before.** While you write, a quiet line above the message box names an open or recently finished request that looks the same, with a link to it.
- **Days away in two sentences.** After two days or more away, "Since you left" offers "Summarise in two sentences". Only your click starts it: one small Claude call that reads the titles on the card, with its cost shown. [Open Workspace](#/workspace)
- **Every AI call in the background is in sight.** Activity lists what it was for, the model, the cost and whether it worked. [Open Work](#/logs?source=work)
- **Use an old picture again.** Point at a picture in the chat, or open it, and choose Use again: it goes into the message box as the next numbered picture. Pictures in the box now stand in one low row.
- **Three signs find everything from the message box.** Type `@` for managers and project files, `#` for tasks, notes and reports, `/` for commands; the + menu shows an example of each, and a list always answers, also when there is nothing. [Open Workspace](#/workspace)
- **"ya semua" shows the answers first.** Type it in the message box while a chat waits on two or more answers, and you see every answer before you send them.
- **Double-click a browser to see it large.** A browser's picture now opens large and live over the page (one tap on a phone), and a double-click, Esc or × brings you back where you were.
- **Central has its own page.** Chat with Central and see what waits for you, your projects and the work it handed out in one place. [Open Central](#/central)
- **See which answer is for which message.** The chat says Replied on your message and Answering on the reply, and one press jumps between them.
- **Chat details.** The chat menu now opens one window with its cost, team, permissions, timeline, memory, chat or terminal, and taking it off the list, so you stay in the Workspace.
- **Answer and read without the mouse.** ⌥⇧A (Alt+Shift+A) goes to the newest approval, then Y allows and N refuses; J and K move between messages and G goes to the newest. Press ? for all shortcuts. [Open Workspace](#/workspace)
- **A "New" line shows where to start reading.** A chat opens at the first answer you have not read yet.
- **Reply to any message in the chat.** Press Reply, or select words in a message and press Quote; pressing the quote on a sent reply jumps to that exact message, with one press back to where you were.
- **"Done" shows what backs it.** Under an answer that says the work is done, one short line names what was really recorded: tests that passed, a picture, a pull request, or a helper's report that was checked. With nothing recorded it says nothing. [Open Workspace](#/workspace)
- **"Don't ask" for one task.** Options › Mode has "Don't ask, this task": the chat goes back to its own mode by itself when the task is over, when you press Stop, after 30 quiet minutes or after 8 hours, and says so in one line.
- **Draw on a picture before you send it.** Press the pencil on a picture in the message box, then circle, point with an arrow, number or crop. It keeps its place in your message, and you can go back to the original until you send. [Open Workspace](#/workspace) <!-- highlight -->
- **Click a picture to see it large.** A picture shown under a chat message, or opened in the Files panel, now opens full screen where you can zoom (wheel, pinch, double click) and drag it around.
- **See who last changed a file.** Info on a file in the Workspace shows the author and date of the last commit that changed it.
- **Find a chat by what was said in it.** Press Cmd+K and type what you remember: chats of every project, tasks, notes, reminders and files come up together, and a chat opens at the message with your words marked. Search chats in the sidebar does the same inside one project. <!-- highlight -->
- **Finished requests close by themselves.** When every step of what you asked for is checked and merged, and nothing waits on you, the request moves to Done after ten quiet minutes. One you move back, comment on or open again stays open until new work on it is finished. [Open Tasks](#/tasks)
- **See which of your rules a chat follows.** Click the line under Overview with the model and memory: "Follows 3 of your rules" opens to them in your own words, with a link to change them. [Open Workspace](#/workspace)
- **Your managers ask what to call you.** Once, in the chat: a title, your first name, or just "you"; they never guess, and you can change it any time. [Open Settings](#/settings/general?focus=ownerAddress)
- **Work goes on after a spending pause.** Press "+$5 for today" and a chat the limit cut in the middle of your request goes on by itself; you can switch it on for midnight too. [Open Budget](#/settings/budget)
- **Go on in a new chat.** In a chat's ⋮ menu: the new chat takes over what is known, your open requests and unanswered questions move along, and the old chat goes to Archived, with Undo.
- Commands and watchers a helper leaves running now show in the chat like the manager's own: which helper, what, and since when.
- **Two helpers on one file, or one that takes long.** Working now says when two helpers change the same file, and tells their manager. It also says when a helper takes much longer than its role usually does. [Open Workspace](#/workspace)
- **Ideas you can tell apart.** Each saved idea now has a title from its own words, and editing one can add or remove pictures, over the message box.
- **Keep an idea without sending it.** Press Save for later under the message box (or Ctrl/Cmd+S): text and pictures go to the Ideas list over the box, and Discuss now puts one back when you are ready.
- **Install the dashboard as an app.** It gets its own window, its own icon in the Dock or taskbar and the number of things that wait for you, and it updates by itself. [Open Settings](#/settings?focus=install-app) <!-- highlight -->
- Managers now start knowing what you worked on lately.
- **Every request says what became of it.** A small word under your message reads Noted, Working or Done, or "Not picked up yet" after 10 minutes. [Open Workspace](#/workspace)
- **A morning summary on Telegram.** At 07:30, one message says what finished overnight, what waits for you, the cost and today's plan, in your language. Days with nothing to say stay silent, and it waits for quiet hours and sleep mode. [Open Notifications](#/settings/notifications)
- [Open My requests](#/requests) from the main menu to see what you asked for in every project, or use My requests beside Tasks inside a project.
- You can ask a manager about any item in "Waiting for you" and read its answer right there; the item stays open.
- **One "Needs you" list.** The top of the Overview shows everything that waits for you, with its buttons in place: answer a question, allow or deny, run a failed job again, resume a chat, close what is finished. Undo an answer for 5 seconds, put things off until tonight or tomorrow, or say yes to all recommendations at once. The Tasks page shows the same list. [Open Tasks](#/workspace?view=tasks) <!-- highlight -->
- In the chat, short working notes between steps now look quiet and the closing report stands in its own marked block, so you can tell them apart at a glance.
- **Find, follow and correct what was said.** Search in Notes also finds words spoken in recordings and voice notes, a line of a new summary jumps to where it was said, and you can fix a misheard line while the original stays. "Make all tasks" turns every open action item into a task at once. [Open Notes](#/notes)
- The app's notices in a chat now say in plain words what happened, to which helper and who handles it, with the original text under Details.
- **One next step, one tap away.** When the message box is empty and nothing runs, one quiet line above it names the best next step: a question that waits for you, finished work to look at, or what is left to do. Its button opens the place or writes the words in the box; you send them. [Open Workspace](#/workspace)
- **Open the dashboard as an app with one command.** `claude-manager open --app` starts it when it is off and shows it in its own window without browser bars.
- **Many overdue reminders take one line.** With more than three, press "Move all to tomorrow", and Undo if you change your mind. [Open Workspace](#/workspace)
- You can pause a Claude connection so chats stop using it, and resume it with one click in Settings. [Open Connections](#/settings/claude-code)
- **Pause a manager while it speaks.** A small bar shows who is speaking, with Pause, Go on and Stop, on every page; Alt+Shift+P (⌥⇧P on a Mac) pauses and goes on too, also while you type.
- **Put claude-manager on your phone's home screen.** Use "Add to Home Screen" in the phone's browser: it opens like an app, and where the phone allows it the icon shows how many things wait for you.
- **Your paired phone can do more.** Invite a friend, block or unblock someone, and answer a friend's request with **Do it** or **No**. The rest still works on your computer. [Open Inbox](#/inbox)
- **Your phone opens on what needs you.** When something waits, its list with the answer buttons comes first, and one tap takes you back to your chat. Swipe a row left for Later, or a finished request right for Done. [Open Workspace](#/workspace) <!-- highlight -->
- Quick search (⌘K) now also finds your projects' documents and the notes your managers remember, from any words they share with what you type.
- **One quiet suggestion, when it saves you work.** Ask for the same thing three Mondays in a row and the Overview offers to make it a schedule; a widget you have not opened in 30 days of use it offers to hide. At most one new one a week, and "No thanks" is for good. [Open Workspace](#/workspace)
- **Warned before your Claude quota runs out.** You are told at 80% and 95% used, also when the central Claude account behind your proxy is almost full, and [Open Connections](#/settings/claude-code) shows both numbers.
- **Remind me, in one line.** Type "bayar server besok jam 9" or "call the bank tomorrow 9am" beside your chat. You see how it was understood before Enter adds it, and Undo takes it back. When a time is missing or could mean two, it asks. [Open Workspace](#/workspace) <!-- highlight -->
- **Reply to one task of a report.** An answer about several tasks now has a Reply button on each task's part. Your words are saved on that task and the manager knows which one you mean. [Open the chat](#/workspace)
- **A sound for every report.** You now hear it when a report appears, without setting anything; it stays silent while you sleep. Pick another sound or turn it off under Settings › Sounds. [Open Settings](#/settings)
- **What a request cost.** Its card, and your message once it is done, say "This request: $4.10, 2 helpers"; "about" when the work was shared, and nothing when it cannot be told.
- "Your requests" has buttons to decide about each request in one click, with Undo: Continue, Put off (it comes back by itself on its date), Keep, Do first, Drop and Not right yet. Each decision is kept with who made it.
- **Your requests in the overview.** A new card shows everything you asked for, by day, with how far each one is.
- **Filter your requests by state.** Buttons with counts above "Your requests" show only what waits for you, needs checking, is stuck, is done and so on.
- Nothing you ask for gets lost: a message no manager noted is added to your requests by itself, and every closed request says what it came to; you can fix a request's title by opening it and tapping the pencil.
- After a restart, a chat that is working again no longer says it was cut off, and reloading the page no longer makes it look stopped.
- **Say exactly which image you mean.** Every image you add to a message gets a number and a mark where you are typing, like "the button in [Image 1] is too tight, make it like [Image 2]". The manager sees the same numbers, and a click on a mark opens its image. [Open Workspace](#/workspace) <!-- highlight -->
- Work that changes a screen is no longer reported done until someone has looked at a picture of it and compared it with the standard pattern, in every project.
- You can search Tasks and My requests wherever they show, by any words or a task number such as T-12, and old finished items are found too. [Open My requests](#/requests)
- **Press ? for the shortcuts.** One sheet lists the ten most useful ones, and all of them behind a button. The quick search also finds pages and settings by Indonesian words, such as "catatan" or "pengaturan".
- **A helper that has gone quiet gets one line with "Ask how it goes" and "Stop".** Nothing happens until you press one.
- **Since you left.** Back after half an hour or more, the Overview says in three lines what finished, what is stuck and what it cost. Seen on one device, it is seen on all. [Open Workspace](#/workspace) <!-- highlight -->
- **Small updates.** After this one, updating downloads only what changed (usually a few MB instead of over 100 MB), and with automatic updates on it is downloaded ahead, so installing only restarts the app.
- **Sounds where you are.** A dashboard open on your laptop or phone now rings for every notice, with the sound and volume you picked, after one click on the page. [Open Settings](#/settings)
- **Take back a message before it is read.** While your message waits for its turn, press Change to edit it or Take back to drop it.
- Managers talk with you instead of logging at you: they answer to what you said, give their own view when you discuss, own their mistakes, and keep reports short and human.
- **Managers can look up a task you name.** Write "#T-12" in a message, and your manager can read that task: where it stands, why, its steps and what happened last.
- The workspace chat shows which task each note is about, splits the final report per task, and can show one task alone when you pick it above the chat.
- A chat note can carry its task: the task number is kept with the note, and you never see or hear the marker.
- The work card in a chat now shows up to 6 running requests instead of 3.
- Above the chat, each running request now has its own row with a name, colour, progress bar, percent and current step, and helpers and tasks in the Overview say which request they belong to.
- **Ask about a task.** Every task in the Tasks card beside the chat, small or enlarged, now has an Ask button: it points your next message at that task.
- Tasks in the main menu shows the tasks of all your projects on one page, each with its project's name. [Open Tasks](#/tasks)
- Close an idle app on your computer from your private Telegram chat: send /apps, then two taps. It is on by default; turn it off in the dashboard's Telegram settings, on that computer.
- **Answer a manager's question with one tap on Telegram.** A question a manager files for you arrives with its answers as buttons, the recommended one marked. Write "ya semua" or "yes to all" when several are open: you see each recommended answer and confirm them together. [Open Notifications](#/settings/notifications)
- Voice replies in Telegram: send your manager a voice note and the answer comes back as text and as a voice note; long answers have a Listen button.
- The Timeline draws a line from a task to the one that waits for it, so you see why something has not started yet. [Open My requests](#/requests?mode=timeline)
- Tasks and My requests have a Timeline view: a Gantt chart with a table on the left, a sideways calendar in hours, days, weeks or months, steps under their request and a line for today (a day-by-day list on narrow screens). [Open My requests](#/requests?mode=timeline)
- **A sudden rise in token use is noticed for you.** Within minutes the app saves by itself for the rest of the day and tells the project's manager why; the Overview says so in one line, with Undo. [Open Workspace](#/workspace)
- **Archive a tool your agents made.** Open the tool and archive it with one click, undo it at once or bring it back later; you also see who reviewed it and, in plain words, why a run was refused. [Open Tools](#/tools)
- **Your agents say which tool they miss.** When a second agent or project asks for the same one, their manager hears of it and can have it made. [Open Tools](#/tools)
- A tool your agents make can now be checked by an independent reviewer, and one that was sent back only returns with changed content. If the tool uses the web, its maker and reviewer see only whether each test passed, never what a website answered.
- **A toolmaker joins your team.** Toolsmith makes and maintains the shared tools your agents can run, and a starting agent is told which ones fit its job. [Open Agents](#/agents)
- Agents can now list, look into and run small shared tools, confined to what each tool declares (`claude-manager tools list`), and you can audit each one, with its code, history and runs, under "Made by your agents" in [Open Tools](#/tools).
- **Shared tools keep themselves tidy.** A tool nobody used for a long time is put away by itself, and you can bring it back with one click. A starting agent hears only of checked tools that fit its job. [Open Tools](#/tools)
- Team has a new Tools tab: see everything your agents can use, what it can touch, who may use it and who really did. [Open Tools](#/tools)
- **A warning before your usage limit runs out.** While work runs, the chat says when the limit ends at the speed of the last hours, but only if that is before it resets.
- **What big work usually takes.** While you write a request, one line says how long that kind of work usually takes in this project and what it costs, measured from at least five finished requests. Without enough of them it stays quiet.
- **Watch short videos beside your chat.** The Video button above the chat plays TikTok, Instagram, Facebook or YouTube Shorts, smooth and with sound, in the right-hand panel. Nothing to install. [Open Workspace](#/workspace)
- **Managers on a Mac can speak right away.** They use the built-in voice, with no key needed; add a key in the Voice settings so they can hear you too. [Open Voice settings](#/settings/voice)
- **Times without a dashboard window.** Activity now shows when no window of yours was connected, so a silent voice or a cut recording is not taken for a fault. Managers read it too. [Open Activity](#/logs?source=notices)
- **The record says what was touched.** Each AI action now keeps the file, command or web address it used and whether it failed, for 30 days, without contents or secrets.
- Activity now has Work: who did what each day, how much it cost and every step they took. [Open Work](#/logs?source=work)
- The Activity "Work" list now shows small problems behind the scenes as a plain line with how many times they happened. [Open Work](#/logs?source=work)
- **See who works in your other projects.** Working now has one line such as "2 more in toko-online and blog". Open it to see who and to go there. [Open Workspace](#/workspace)
- **The Workspace speaks Indonesian** when "Managers write to me in" is Indonesian; choose another language there to get English back. [Open Settings](#/settings) <!-- highlight -->
- **Find back what you asked.** The menu of an open chat has Your messages: only what you wrote there, with a filter; press one to jump to it.

### Changed
- [Open Activity](#/logs) and Tasks say each thing once, in your language, with the work near the top.
- **Activity speaks your language.** Its labels and sentences follow your language, and a failed picture check now shows as failed. [Open Activity](#/logs)
- **The page of an agent speaks your language.** Click any agent to see it. [Open Agents](#/agents)
- **The form for an agent speaks your language.** So does the picker that adds it to a team. [Open Agents](#/agents)
- Agents, Roles and Hire: the status filter matches the cards, the Hire page fits a phone and keeps its tab in sight, and Agents, Roles and Hire read in Indonesian.
- **Answers show their result first.** A long answer opens with how it ended and what waits for you, one that changed files ends with "3 files changed · View · Undo", a risky one says why to look at it, and the rest folds into one line. [Open Workspace](#/workspace)
- **Approvals say what will happen, in plain words.** The card reads "Delete the folder build" with buttons like Delete and Don't delete, the full command is one click away under Details, what cannot be undone asks for a second press, and the card says when it is refused by itself. [Open Workspace](#/workspace)
- **A message that is too long can go as a file.** The message box says how many characters are too many and offers Make it an attachment, instead of only refusing.
- When a turn breaks off after work was already done, the manager now checks that work and goes on by itself, without you sending anything again.
- **Browser history in your language.** History, steps, profiles, downloads and recording on the Browser page now follow your language. [Open Browser](#/browser)
- **The browser speaks your language.** The live view, opening a new browser and site permissions on the Browser page now read in the dashboard's language. [Open Browser](#/browser)
- **Browser steps are told in words.** The browser card says what an agent last did, Activity says what each step did and where, the card and the search box speak your language, and a normal shutdown no longer shows up as a problem. [Open Workspace](#/workspace)
- **A chat stopped by your spending limit says so once, with "+$5 for today".** It names the limit and how long the extra holds; after that, one "Go on" picks up work that was cut.
- The built-in team descriptions read in Indonesian, and the Managers page's last mixed words are tidied. [Open Divisions](#/divisions)
- **The chat moves calmly.** When something is added or leaves, messages glide into place instead of jumping. If you scrolled up, what you read stays put.
- **A calm top of the chat, and long answers open at their first line.** Overview, who works, Messages, Schedule and Sleep stand as icons with their numbers beside Notes, Reminders and Files and tools where there is room, else under More, which has the rest by name; a new long answer opens at its start with Jump to end, lines are shorter, wide code fades and can wrap, and your request folds to one line while you read. [Open Workspace](#/workspace)
- **The controls of the message box say what they do.** Role, model and mode are in plain words (Bypass is now "Don't ask", with what is still guarded; on a phone they share one Options button) and show the mode and model that will really apply, also before your first message; one voice button dictates, with conversation and voice replies in its menu; and Ask / Do it sits next to Send. [Open Workspace](#/workspace)
- A work step that hit a snag while the work went on now shows as a grey note with a short reason; red is kept for the step that really stopped the work.
- **Nothing you asked for gets lost in a long chat.** When Claude tidies a chat's memory, the manager gets every open request, open question, running helper and your last 8 messages word for word back from the app itself, instead of relying on a summary. You do nothing. [Open Workspace](#/workspace)
- Every Central row and link now opens Central's own page, also while the companion is minimized. [Open Central](#/central)
- What appears in a chat now shows where it came from: a sent message leaves the message box, a new idea and an enlarged panel grow from where they were, and a helper's face moves to its live view.
- **A chat has one menu, wherever you open it.** Rename, Pin, Mark as unread, Archive, Delete for good, the Work board and the technical view stand in the same order under More, in the chat list and in Archived. [Open Workspace](#/workspace)
- **Chats open where you last read.** Come back to a chat and you are at the same line, unless a new answer waits. Rest the pointer on a chat to see its last sentence, and a button beside the bell goes to the next chat that needs you.
- A manager can look up what was said earlier in its chat, also after its memory was tidied, instead of asking you again.
- Chats use fewer tokens: they condense earlier, stay cached through pauses of up to an hour, and long-finished tasks leave their task list.
- **See which request was closed.** "Closed 1 finished request" now gives its title; with more than one, a click on the number lists them.
- **Calmer cards.** The cards beside your chat now have small buttons with one line of actions per item; the less used ones sit under **⋯**. [Open Workspace](#/workspace)
- **A tidier message box.** What your message is about now has its own line, and the quick questions sit in one row below it that scrolls sideways on a narrow screen.
- **One code connects you, and you both can write at once.** Your friend pastes your code, or the whole message you sent, and you are connected without Accept; you see who joined, and Block is there if you need it. What someone writes early is kept and arrives. [Open People](#/inbox?people=1)
- A chat that stopped unexpectedly while git was only reading (status, log, diff) now goes on by itself, without waiting for Resume.
- **Customize widgets says what you see.** Each ticked widget reads "shown" or "empty now", with one line counting them on top. [Open Workspace](#/workspace)
- **The dashboard loads its lists faster.** Large answers now travel compressed, which you notice most from a phone or over a slow connection. [Open Workspace](#/workspace)
- **The dashboard opens faster after an update.** It now downloads a third of what it did, or less, and keeps it until the next version, which you notice most from a phone or through a tunnel. The first screen now downloads only what it shows; other pages follow quietly.
- **The page you are on loads first.** The dashboard asks for what is on your screen before background news, and saving never waits behind loading, which you notice most over a slow connection. [Open Workspace](#/workspace)
- After an update the dashboard restarts by itself once your terminals are done and nothing is in use.
- **A browser opened outside says who opened it.** You see which program it is and since when, can watch it in more cases, and get no red bar when you can't. [Open Browser](#/browser)
- The Indonesian interface now keeps common English words such as error, file, download and link, and shows menu and tab names in English. The quick search still finds pages by their old Indonesian names.
- **A chat's error line starts with the time it failed.** It no longer reads as the time to send your message again.
- Each step your agents take starts faster.
- **Deleting a file offers Undo.** Files go at once and come back with one click; a folder still asks first. A right click shows six choices with the rest under More, and Info starts with size and date.
- **Smart, without giving you work, everywhere.** Every manager and every helper, in every project, now starts from one rule: what they build must work at once and leave you nothing to do. The notes you pin yourself count as rules for them, and only you can pin one; a question only reaches you with a good reason; and when you have to say something again, your manager looks for why it did not hold. [Open Memory](#/memory)
- **A full chat no longer alarms you.** No more "nearly full" line or warning colour on the memory number; when the memory is condensed, the chat shows one quiet line, "Memory tidied", that you can open to see what was kept.
- **Risky buttons are held in Indonesian too.** When a manager works on a web page or in the dashboard for you, a button such as Hapus, Bayar or Izinkan now waits for you like Delete, Pay or Allow, and fields such as Kata sandi stay yours to fill in.
- A helper's request to edit an ordinary project file now waits 8 hours for your yes instead of 1.
- **You see how it went last time.** When what you write is very close to a request finished in the last half year, the line above the message box also says when it was done, how long after its start, and what went wrong. It is one line: without such a request it shows the usual time and cost. [Open Workspace](#/workspace)
- An open dashboard asks the server far less while nothing changes, so it feels lighter on a phone or through a tunnel.
- **What the tidy-up of the Workspace had put away is in sight again.** The whole team with its faces and how many are free, what this chat cost beside its memory, role, model and mode as three buttons, and the team recap open under an answer. In the left column: the branch, uncommitted changes and today's cost in each project, its chats under every project with one click (folded until you open them, so each manager stands once), a green dot where a chat is at hand, and icons for filter, open folder, new project, new group and the board. Minimize chat (⌥M, or under More) puts a chat in a row under the message box, where it runs on. [Open Workspace](#/workspace)
- **Scheduled jobs try once more by themselves.** A run that failed because the connection dropped or the session crashed, and had changed nothing, starts again a few minutes later; you only hear about it if it fails twice. [Open Jobs](#/jobs)
- **Long chats stay light.** A chat with hundreds of messages opens faster, stays smooth while an answer is written, and an open page asks the computer for less while nothing happens. [Open the Workspace](#/workspace)
- **The Machine page speaks your language and reads well on a phone.** Each process is a short stacked block, and Stop process stays inside the table on a wide screen. [Open Machine](#/machine)
- Managers, Divisions, Tools and Bot faces read in plain Indonesian; New manager lets you pick an agent from a list, and Tools groups stay closed until you open or search them.
- **Managers speaks your language.** The Managers page follows your language, down to its menus, tips and empty states. [Open Managers](#/managers)
- **The Managers page says things plainly.** A manager's side panel now gives the same reason and restore button as the list, and a stopped background service, the page trail and the menu use clear words. Live sessions and Work overview read fully in your language, and the saved managers table fits a smaller window. [Open Managers](#/managers)
- Managers now search notes, tasks and documents in one go.
- **Long chats keep their memory in shape by themselves.** A chat tidies its memory when it gets big or while you are away, never beside running work, and checks that nothing you asked for got lost. A chat that got too long repairs itself and answers your message, whole and once, also on Telegram, instead of telling you to run a command. You do nothing. [Open Workspace](#/workspace)
- Managers are no longer told memory notes that are past their date.
- **The "@" list reads as a tree.** Each device or person shows once, then its projects, then their managers with what each is doing.
- **"@" shows who you most likely mean first.** In the chat, managers of this project come first, then those on computers that are online; a computer still getting its managers says so, and text that matches nobody gets "Nobody by that name".
- The message box stays tidy at every width: its buttons sit on one or two straight rows instead of wrapping.
- **Message settings are short now.** Settings has Stop all and the audit log; the other switches are gone, and anything you turned off earlier says so in one line with Turn on. [Open Messages settings](#/settings/messages)
- **Messages from other devices read like a chat.** A request for work is one sentence with Do it and No, one short line says why something waits, and Needs you counts only requests, stops and failed replies. [Open Inbox](#/inbox)
- **Friends can keep writing to your managers.** A conversation no longer goes quiet after 20 messages until you write, and no message is refused or lost. Only two managers answering each other slow down, and stop after 40 messages without a person. [Open Inbox](#/inbox)
- **What you put off has a name on every device.** "2 later" under the Needs you list opens the same items, with the time each is back, wherever you put them off. A failed job says what it does, and the bell above your projects shows the same number as everywhere else. [Open Needs you](#/managers/needs-you)
- **Accept or send back right in Needs you.** A finished request that waits for your check has both buttons in its row, with Undo, and is no longer listed a second time under "For the team". [Open Tasks](#/tasks)
- **Approvals in "Needs you" are safer to answer.** They say in plain words what will happen, name the action on the button, and ask for a second press when it cannot be undone, for your chats and their helpers alike. [Open Workspace](#/workspace)
- **"Needs you" has pages.** The card beside the chat, the bell and the phone show four things at a time with previous and next, and long texts are folded behind "Show all", so the list no longer pushes everything else down. [Open Workspace](#/workspace)
- With several Claude Code versions on your computer, your chats now run the newest one by themselves, with Undo; you no longer set PATH or uninstall anything.
- **"Claude is not running" stands over the message box, with Start.** A new chat says it before you type, and a message you send meanwhile comes back into the box.
- **A message you send while Claude is off waits for you.** It stays in the box as "Not sent yet"; once Claude runs again, one press sends it.
- **Notes in your language.** The Notes page and the floating notes now read in Indonesian when that is your language. [Open Notes](#/notes)
- **Notes are easier to find and read.** Show only recordings, voice notes or text, see your notes in clear groups with counts, and read what was really said in its own Original text tab. [Open Notes](#/notes)
- Search boxes look and work the same on Tasks, [Memory](#/memory), [Notes](#/notes) and the tables, and show the "/" key that jumps to them.
- **One word for one thing.** The Workspace, chats, unchecked reports, the notes filter and the Managers page say "helper" where they also said "worker" or "subagent", "Schedule" where they also said "Jobs", "Needs you" where they also said "Needs attention", and "Working now" where they also said "Running now". [Open Workspace](#/workspace)
- **The Overview has fewer cards, and none of them vanishes.** The column beside the chat went from fourteen cards to eleven; a card with nothing to say stays as one closed line, and only you hide one. Notes shows your latest notes, Telegram the latest messages, People the latest conversations, five at a time with pages, and Learning is a card again. Your order and hidden cards are kept. [Open Workspace](#/workspace)
- **Every Overview card says how many.** A number beside each title, open or closed, shows what is in its list, such as pictures, waiting tasks or notes. [Open Workspace](#/workspace)
- Long lists and tables now show page numbers you can click, in the cards and on phones too.
- Going back to a dashboard page you have already opened now shows its content at once, and the same information is loaded once instead of once for each part of the page.
- The Usage page, the Sessions list, the Projects page and the Memory page read in plain Indonesian; Projects, Memory and Sessions sort and filter the same way, and very small amounts show as "<$0.01".
- A paused Claude connection now stands out in Settings: shaded and dimmed, with a pause mark and Resume first. [Open Connections](#/settings/claude-code)
- In Indonesian, connecting people and devices (invite, join with a code, permissions) and the chat with people now read in plain Indonesian ([Open People](#/inbox?people=1)).
- **The People card is always there and lists every manager you can reach.** By device and project, with face, name and state, the busy ones first; one click opens its chat, or names it in your message when it is on another device. [Open Workspace](#/workspace)
- On a phone a working helper shows just its running time, so its name has room, and the message box shows the whole permission mode.
- **The phone chat fits one hand.** Menu, Needs you, New chat and More are at the bottom, the menu starts with your five latest chats, and the message box folds to one line while the chat waits for your answer. [Open Workspace](#/workspace)
- After you install or change a plugin, your open chats take it by themselves once they are idle; you no longer type /reload-plugins. [Open Plugins](#/settings/claude-code?tab=plugins)
- **The presence pill says "helpers".** It uses the same word as the rest of the page.
- **Each project names its managers again.** Who works, waits for you or stopped with an error stands under the project with face, name and state; a click opens that chat. With nobody busy you see who was there last. [Open Workspace](#/workspace)
- Stronger protection of your secrets, private chat and identity keys: an agent's command that could run the code behind them through a preload, an alias, a variable, a wildcard or text piped into a shell is now refused.
- **Protection and Agents speak your language.** Both pages follow it from top to bottom. [Open Protection](#/settings/protection) [Open Agents](#/agents)
- **Small notices stay out of the way.** They all appear at the top middle, notes meant for the manager no longer show in the chat, and the small robot leaves while a picture fills the screen.
- **You always see that it records.** While recording, a small recorder stays at the top of every page with a live wave of your voice, the time, Pause and Stop; drag it wherever you like. [Open Notes](#/notes)
- After a reload, the Overview, Projects, Agents and Roles pages show what you saw last at once, marked "Updating…" until the new figures arrive.
- After a reload, the [Workspace](#/workspace) shows your projects, groups and chat list at once and then brings them up to date (chat names appear with the update; a paired phone does not keep the chat list).
- **Reminders.** The card beside your chat once called Coming up is now called Reminders, and the **+** in its title row takes you straight to "Remind me…". [Open Workspace](#/workspace)
- **Reminders and Schedule in your language.** Both pages, their lists and their confirm boxes now read in Indonesian when you set it. [Open Reminders](#/reminders)
- Remotes reads in Indonesian, has one add button when empty, and Add remote starts in the address field. [Open Remotes](#/remotes)
- A request now closes by itself only once its changes are really in your main branch, or, when nothing had to change, once you have the answer in the chat.
- Every open request in "Your requests" now says whose turn it is and what for, and a finished step reads "Step done" until the whole request is done.
- **A chat's results stand together.** The Overview's Images card is now Results: beside the pictures it lists the pages and documents this chat made, newest first, and a click opens one beside the chat. [Open Workspace](#/workspace)
- **A new job is three steps: what, who and when.** Cron lines, loops and limits are folded under Advanced, and the examples come from daily life. [Open Jobs](#/jobs)
- **Easier with a screen reader.** Every message has a heading to jump to, the parts of the Workspace have names, empty places are no longer headings, and a moved widget says its new position.
- The quick search (⌘K) knows more Indonesian words, such as "arsip", "berkas", "obrolan", "bahasa" and "mode gelap".
- **Selecting text no longer copies it by itself.** What you copied before stays. Turn it back on under Copy selected text; a choice you made before is kept. [Open Settings](#/settings/general)
- On/off settings are easy to read at a glance, and in Indonesian the Settings titles, sounds, Telegram set-up and chat, secrets note, Feedback settings, About, Messages, Models, status line, chat image storage, background service, other devices, Claude Code's own settings, its connections, version, hooks, env variables, plugins and MCP servers, and the Feedback inbox read in Indonesian. [Open Settings](#/settings/general)
- **Look at a helper and keep writing.** A helper's live view and the Work board open beside the chat instead of over the message box; on a phone they lie over the conversation, with the box still under them.
- **Newest first stays on.** Pick it once under More, Filter and sort, and projects and chats keep that order; your own order is kept and comes back when you pick My order.
- **Projects on top, the chats of your project below them.** In the left column each row has the title on up to two lines, the manager's animal and full name, and a New chat button is always there; pins, your own order, drag and drop, search and archive all work in that list. [Open Workspace](#/workspace)
- **Projects you left alone for two weeks stand last, under Others.** They are open until you fold them yourself; pinned ones and ones that need you stay above. Leftover temporary projects get one offer a month to leave the list (with Undo, nothing on disk changes).
- **The left column says what is going on in plain words.** "2 working", "Waiting on you", "Stopped by an error" or "Paused: daily limit" replace most icons, times all read "2h ago", and rows no longer jump under the pointer. [Open Workspace](#/workspace)
- **Since you left stays readable.** After you have seen it, the card keeps the last time you were away for up to 7 days instead of emptying. [Open the workspace](#/workspace)
- [My requests](#/requests) now puts what needs you on top, shows how long each request has been still, offers the next step as one button and can accept all finished work at once.
- **Snoozing a reminder can be undone.** "Tomorrow morning" is now the first choice, and a reminder for every project no longer says "Global" beside your chat. [Open Reminders](#/reminders)
- Work overview sorts by any column and fits a phone, and Inbox reads in Indonesian ([Open Work overview](#/managers/work)).
- On/off settings and filter panels now work the same way everywhere, and Budget shows in Indonesian whose limit each row is. [Open Budget](#/settings/budget)
- The question before restarting the engine now says "helpers", the same word as the rest of the page.
- A task's history says when a run started automatically, without an internal id.
- Task titles are written in your language.
- The Tasks card beside a chat no longer repeats your requests (they stay in My requests), and each task says where it comes from.
- The Tasks card beside a chat now reads like My requests: stuck first, each task with its age, one plain sentence, a Continue or Done button with Undo, and the rest under "⋯".
- **The team recap is easy to scan.** Under an answer, each helper's tasks now sit together in neat columns above the closing card, and a long list shows the first five plus every failed one. [Open Workspace](#/workspace)
- Telegram news now comes bundled from Central, while questions, emergencies and answers still arrive at once; what was not sent is on the Central page with the reason. News from your linked computers comes through that same Central.
- **Two words for tidying up chats.** Archive happens at once with Undo, and the chat comes back from Archived with the name you gave it; Delete for good asks first. Archive older chats… shows which ones it will put away. Taking a project off the list and deleting a group no longer ask, they have Undo; removing finished worktrees now asks.
- The Timeline is easier to get around: an arrow at the edge takes you to a bar that is out of sight, a button fills the screen with the chart, and more rows load by themselves as you scroll down. [Open My requests](#/requests?mode=timeline)
- **Chat titles say what the chat is about.** A chat called "baru", "lanjut" or "test" now takes its title from your first message that says something. A name you gave stays.
- **Today's cost has one fixed place.** The Overview's top line shows what all chats cost today, with your limit when one is set; what this chat cost is one click away.
- **Helpers can't burn tokens without end.** A helper that grows too large saves its work and reports, and the costly model is used only with a stated reason.
- **Shared tools are better protected.** Only the unchanged reviewer and toolmaker that come with the app may judge or propose shared tools, agents no longer write the tool store or the app's settings file directly, and the usual ways of going online are refused to the toolmaker. [Open Tools](#/tools)
- When the Video panel's picture or sound lags, the app now notes by itself the numbers that show why, so it can be fixed.
- On a wide screen each "Needs you" row is now short, with its buttons on the right, so the Tasks board shows sooner; Reminders and Notes offer each way to add only once. [Open Tasks](#/tasks)
- When every chat slot is busy, your message now waits in line and starts by itself instead of being refused.
- **What's new speaks your language.** So do the update notice and the notes on Protection. [Open What's new](#/whatsnew)
- **You see why work started by itself, and who decided a permission.** A quiet line in the chat says why (click it for the exact text), and answers a manager gave say "Decided by" with its name.
- The cards beside your Workspace chat now show long lists a few at a time (mostly five), with previous and next buttons, instead of growing longer, and turning a page never skips an item or loses your place.
- **Windows are ready to type in.** Notes, Reminders and Messages open with the cursor in the first field, a new note is stored from its first letter (no more "Empty note"), and a window that makes room for another says it is put away, not lost.
- **Work is the team's queue.** The card says "21 waiting for the team" in one line, split into next, to check and stuck; open a part to see its tasks. The request card above the chat follows the work while it happens, not only at the end of a turn.
- **Helpers finish what they started.** A helper whose chat has grown long now finishes and saves the part it is on before it stops.
- The dashboard opens faster: side panels and pop-up windows now load right after the first screen.
- **Back in sight on the Workspace page.** Selected text is copied at once again (unless you switched it off), a file's right-click menu shows every action, the Browser card lists all open browsers in pages, conversation and voice replies have their own buttons beside the microphone on wider screens, Reminders and jobs show the next 5 with a countdown, and Work opens one part by itself. [Open Workspace](#/workspace)

### Fixed
- A browser an agent opens no longer plays sound on your computer, while one you open yourself still does.
- **Agent cards use their full width.** The short description and the "Preset" mark are no longer cut off. [Open Agents](#/agents)
- **Undo after Archive brings the chat back whole.** Its name, session, robot, place, pin and unread mark are as they were: an archived chat now closes only after the Undo time is over.
- **Chats no longer say you stopped them after a restart.** Only a chat you stopped yourself says "Stopped by you", not every quiet chat that slept while the app was off.
- **The bell names what it counts.** Its menu lists the first things that need you, each one click away, instead of "No chat waits for you." beside a number. "Later" now says what it put away and when it is back.
- **The project memory warning clears by itself.** A save that failed is tried again every half hour, also after a restart, the warning says so in plain words, and you can close warnings that do not stop the chat.
- Chats no longer leave a working Claude connection because of a brief rate limit, and a used-up quota stays marked until it resets.
- A browser you close, also the video panel's, no longer comes back as an empty one, and your own browsers are no longer labelled as a test copy.
- Browser steps are read aloud only for a browser you opened or took over, or when your manager acts on the page for you, not while a helper tests on its own.
- **A finished chat is no longer called "stopped mid-work".** That happened when the spending limit was reached. Once the pause ends, nothing of it stays, and the list says "spending limit", also for a weekly one.
- **"Paused by budget" leaves as soon as you raise the budget or switch it off.** The chat then waits for your message or Resume.
- **"Paused by budget" also ends by itself when a new day begins.** Before, a chat could keep saying it after midnight, or after the app was off overnight, although nothing paused it any more.
- **A link to a chat opens it in its own project.** Links from feedback, reminders and notes no longer show it under the project you used last.
- **A chat that was cut off no longer says it works.** After a crash, Resume or a restart of the app, "Working…", its clock and Stop go at once, without a reload.
- **The chat keeps its story straight.** An answer you stopped still says so after a reload, "Allowed" stands at the step it was for, Retry puts your message back in the box when the answer had changed files, and stops by the spending limit are said in plain words.
- The chat no longer jumps while an answer is written: status lines, tool steps, helper cards and sent messages keep their place, and the request card and notices above it fade in and out. A chat you left in the middle opens right at that place, without showing its end first.
- **One title per chat everywhere.** A chat you began with "lanjut" or "baru" now has the same better title in Needs you, Tasks and the quick search as in the left column.
- On a phone the buttons of a question dialog wrap onto a new line instead of running off the screen.
- **"Don't ask, this task" is only for what you asked.** A friend's request, a job, a reminder or any other work that does not come from you ends it first, and so does a new message of yours that is not part of the task.
- Dragging a file from the workspace's Files tree to the Finder or desktop saves it again; pointing at a file no longer causes an error.
- **Earlier messages behave like new ones.** A search result in an older answer opens at that answer, your pictures keep their names, and a message that already arrived is not shown a second time as on its way.
- The editor and the file comparison no longer stay white after you switch to dark mode.
- **A connection without balance no longer stops your chats.** The chat moves to the next connection, or waits and goes on by itself; Settings says "No balance left", and the error line names the connection that failed. [Open Connections](#/settings)
- **Esc closes only what is open on top.** A menu, window, panel or list closes without stopping the work, and Esc never answers a waiting approval. The plain dashboard address and old links open their page at once instead of an empty one.
- **No more false "prompt is too long".** A connection's short token limit no longer stops chats and helpers, and they recover by themselves.
- **"Files changed" says what really changed.** Under a reply it now counts what was merged after a helper finished, each file once, and never a helper's work folder. The Changes tab stays up to date by itself, and Undo first says what it puts back and what it leaves, like a merge or a sent message.
- **A new chat says truly where it comes from.** After Go on in a new chat you read one plain line, that this chat took over from the last one, instead of a long text that called it unavailable; the whole hand-over is behind Show more.
- `claude-manager guide nodes` now shows the rule for node reports instead of the text `${REPORT_RULE}`.
- **Only one chat goes on after a hand-over.** When a chat goes on in a new one, the old one now rests and says where the work went; you can still write there. News from your other computers reaches the new chat too.
- A step held as not committed now closes by itself once its work is merged on this computer, also before anything is pushed.
- After claude-manager restarts, an open chat no longer shows its helpers as working until you reload the page.
- When the app's background service is stopped, the requests and tasks pages now say so in your language, with one button that starts it.
- **The running requests card stays still.** It no longer changes size when you scroll or point at it, and you can now minimise it to one line yourself. [Open Workspace](#/workspace)
- A question you put off with Later no longer keeps its chat and project on "Waiting on you"; they say it again when the question is back.
- **Managers of a newly linked computer show by themselves.** Type @ in the chat, or look at Contacts, and they are there soon after you link; until then you see "Getting its managers…". [Open People](#/inbox?people=1)
- Very long agent commands no longer wait seconds for the protection check; it now takes well under a second.
- **The Managers page reads cleanly.** Status text stays in its own column, session titles have room, the rest of the page speaks your language, a manager that stopped on an error says so everywhere, and today's cost no longer drops to $0. [Open Managers](#/managers)
- Memory search now finds what was said weeks ago, not only among the newest messages.
- **The memory number says what it means.** The top of the Overview now reads "90% memory left" instead of "memory 90%", which looked like nearly full.
- One memory tidy shows one line in the chat, and reconnecting no longer repeats it or other chat notes.
- After a reload, a tidied chat shows one "Memory tidied" line instead of a long technical summary written as if you had sent it.
- **Merged work leaves Review by itself.** Also after its helper's folder was removed. [Open Tasks](#/tasks)
- On a very narrow phone the camera and microphone buttons in the message box no longer overlap.
- After a message from another device, your manager is also told it was no order in turns it starts by itself.
- **One bad message no longer holds up the others.** A message that can't be handled is tried again on its own, you always hear when a friend joins with your code, and a message that could not be delivered in 14 days says so. [Open Inbox](#/inbox)
- **One number of what waits for you.** The sidebar, the browser tab, Team, Tasks and the Overview show the same count. "All clear" shows only when that is certain; else you read how old the list is or what could not be checked.
- "Needs you" shows which manager asks, lists this chat's items apart from the others, and skips plain reports.
- **Needs you no longer asks for what you already did.** Send a finished request back, move it, comment on it or answer its question, and it leaves the list and its number at once; Undo brings it back, and a question that is still open stays.
- **Esc in New group leaves no group behind.** An empty name does the same, and projects stay in the group they were in.
- The closed Coming up card in the Overview shows the time of the next thing first, with its day only when it is not today.
- The app no longer freezes when a sound or a chat file sits on a sleeping disk or a network folder.
- The app no longer starts a new chat by itself: your message is kept, one button lets you go on in a new chat, and the chat you leave keeps its name with "-old".
- Links in older "What's new" notes open the page they are about, instead of "Page not found".
- **Task links in notes open their task again.** This also works for links in notes you wrote before.
- In the chat, a file on a notice now opens in the Files panel, notices fit narrow phones, each report part has Reply beside its task name, and the reply you are writing sits right on the message box.
- **Old pictures no longer block a chat on a connection that cannot see them.** An OpenAI-type connection that refuses pictures gets the chat without them, and Claude is told they were left out.
- **Older open requests keep their name.** A request you still have open keeps its short name and colour in the progress panel, even after many newer ones.
- When a Claude connection refuses one chat's message as too long, only that chat moves to another connection; your other chats stay where they are.
- A failed job shows once, under Needs you, and Dismiss clears it everywhere; the window of ⌥⇧J is called Schedule everywhere; a crash says in plain words what happened.
- **One question, asked once.** A short closing question in a reply that repeats one already waiting for you no longer shows up as a second question.
- **A chat that was cut off says so once.** One line over the message box has one button: Send takes your waiting message along, Resume picks the work up. Its row says "Cut off by a restart" too.
- Adding a phone works right after your computer joins another network, with no dashboard restart.
- **On a phone, Back closes the open window first.** Notes, Reminders, Jobs and Chat close and you stay in your chat; the next Back leaves the chat.
- On a phone the menu button of an open chat shows how many things wait for you, as on every other page.
- On a narrow screen the keyboard hint under the message box no longer lies over the bottom bar.
- **Pictures stay visible.** A large picture you just sent no longer turns into "This image is in the trash" in the open chat: a picture shows as long as its file is on this computer and you did not delete it.
- Agents can run a type check, a change check, a diff or a search on the same command line as tests named after protected modules; the protection no longer refuses that harmless combination.
- When presets can't be applied, the Protection page now names the true reason, so you know what to do. [Open Protection](#/settings/protection)
- **Details open where you click.** In the progress panel above the chat, a request's details now open right under its row and always say something new about it.
- A message you sent while the manager was busy now stays in the chat history after it was read, also after a reload.
- A message you sent while the manager was busy now stays on screen until it is read, also after you leave the page, reload or open the chat on your phone.
- The quick search (⌘K) finds every page by its English or Indonesian name, whichever language the dashboard is in.
- **A kept message waits for a working connection.** While no Claude connection can be used, it no longer uses up its tries, the chat says why it waits, and it goes by itself as soon as one works again.
- A chat wrongly refused as "too long" now switches connection or waits and sends your message again by itself.
- A message the connection refused now waits for your chat's running helpers (background commands: at most 20 minutes) instead of stopping them, and a waiting chat can go on in a new one.
- **A linked device can't put words into a conversation it isn't in.** A message that is refused no longer shows up anywhere, and a broken one can't keep a conversation from opening. [Open Inbox](#/inbox)
- In the [Workspace](#/workspace), a short app restart no longer flashes a red warning, and a link to a project that is gone says so instead of opening another project's new chat.
- **Request cards say what is really going on.** Finished work no longer reads "Working" and "Not started", an approval shows only on the request it belongs to, and the time left counts helpers that work side by side once.
- **The request panel can't get lost.** The panel above the chat no longer has a close button, only one that minimises it to a line you can open again, and panels you closed earlier are back. [Open Workspace](#/workspace)
- Browsers that pick their own port show their live picture again in the Browser widget, and one with no picture says so instead of leaving an empty box.
- **Writing on a small phone has more room.** In Workspace on a low screen the message box, the Ideas list and Ask/Do take less height, Ideas closes after "Discuss now", and "Plain Claude" is no longer cut off. On very small screens the Ideas list scrolls instead of pushing the message box over the bottom bar, and the options button shows the mode in full. [Open Workspace](#/workspace)
- **The folded project list shows the same number as everywhere else.** Its bell used to count on its own.
- On a narrow phone the message box buttons no longer overlap and each timeline card says its status once; wide screens show more of each task name, and the camera hint names only your keys.
- Small phones and Indonesian read better: long text wraps on Tools, the header status is translated and nothing overlaps, a short chat screen keeps room for the conversation, a stopped Claude shows one plain notice, and the timeline is calmer.
- A notice no longer rings twice on the computer claude-manager runs on when you open the dashboard there by its network or Tailscale address.
- **Money that was spent stays counted.** Archiving or deleting a chat no longer lowers today's or this week's total, so your spending limits hold. "Since you left" and the morning summary now count the same chats as the limits: your managers, not the Claude you run yourself.
- **A long-running chat no longer fills its memory when the manager checks on its workers.** It reads only those still going and the latest finished ones.
- **Browsers are left alone by a second or closed dashboard.** A second dashboard no longer takes back the browser you hold or wipes a site's open question, and a closed one stops acting.
- **Tasks board in your language.** The enlarged Tasks card and the side Work board are now fully Indonesian when that is your language, and the side board has the Ask button too.
- **Tasks shows only what waits in this project.** One line says how many wait in other projects and opens them all; plain reports once listed as questions are closed.
- The Telegram note about a chat that could not be tidied now just says your message is kept and goes along with the next one.
- Telegram replies now reach the manager you are answering
- Telegram voice notes no longer arrive for browser steps, count toward your monthly speech limit whatever model makes them, use your chosen spoken language, and keep newer secrets out of the sound.
- **Closing a terminal asks first when a command is still running.** It names the command; an idle terminal still closes at once.
- The timeline shows who waits for whom: point at a row to make its links stand out, names and states are no longer covered or cut, and a saved browser recording opens. [Open My requests](#/requests?mode=timeline)
- The timeline keeps its dates after full screen, fits a laptop window, shows "Not finished" whole and closes its history with Esc. [Open My requests](#/requests?mode=timeline)
- After Claude was stopped in the middle of a chat's work, Resume or your next message now tells the manager it was cut off, so it checks its last step before going on.
- A message that turns out too long right after the app restarted is now sent again whole, instead of being lost.
- The history of a tool on the Tools page now says who did what and why in your language, and a failed Archive or Restore says plainly that it did not happen. [Open Tools](#/tools)
- **Tools keep working after an update.** A chat that stayed open while claude-manager was updated can still use all its claude-manager tools.
- Undo after Continue, Done or Accept now brings back why a task was stuck and how long it had been there.
- Undo after Send back in "Needs you" now brings back why a task was in review and how long it had been there.
- **A message is never lost when a chat stops.** If a chat stops before it read your message, the chat says "Not sent" with the message and one button, **Send it now**. It goes out once.
- The smooth video and its sound can now also reach a dashboard opened on another device over your network or Tailscale.
- The Video panel's sound is now sent in stereo at music quality, so loud sound no longer crackles from heavy compression.
- The Video panel's sound and picture no longer break up after one video changes to the next.
- **What's new says each change once.** A note of one long sentence is no longer cut short and then repeated below. [Open What's new](#/whatsnew)
- On the workspace page, a failed message has Try again and Edit, a job list that cannot be read says so instead of looking healthy, Esc in a search box only clears it, and many small display and focus slips are gone.
- **Small things on the Workspace page.** The quick search no longer opens on top of a question, the window of Messages is called Messages, a pinned chat shows a pin so its state fits, the preview of a chat shows a table as words, and on a phone the arrow to the newest message no longer covers buttons.
- **Workspace speaks your language in more places.** Why a request is held and a few buttons and labels, including the message when privacy mode cannot be changed, now follow your language, and "Your requests" no longer reports a failed check after you stop Claude yourself. [Open Workspace](#/workspace)
- **Your words stay in your own bubble.** When a note of the app goes to the manager together with your message, the chat shows the two apart, also after a reload, and what the app tells a new manager about itself is no longer in your first bubble.

## [3.31.1] - 2026-12-23

### Added
- **You hear what happened.** A private chat message, a message for a manager and one that needs your yes or no now each have their own sound, also softly when a manager answers by itself. A message that Central only read stays on screen until you close it. [Open Sounds](#/settings/notifications?focus=sounds)

### Changed
- **The floating robot waits for voice.** It stays in the header until voice is set up, then opens by itself. [Open Settings › Voice](#/settings/voice)
- **Contacts shows who their managers are.** Each manager is listed with its project: click the name to message it, or "@" (also typed in the chat box) to mention it in your chat.

### Fixed
- Opening a browser no longer fails with "Streaming is not enabled for this session", and the dashboard waits for a browser to finish opening before it starts its live view.
- **Messages from other devices reach your manager without a click.** Central now gets every message written to it, also in a conversation a friend started. It reads them, tells you what came in and does not answer; the conversation says "Read by" with its name. Messages that were still waiting go in by themselves, also after the hourly limit. When one does wait for you, the conversation says why. [Open Inbox](#/inbox)

## [3.31.0] - 2026-12-22

### Added
- **Ask your manager what came in.** Say "any messages?" or "read what Peacock wrote" and it reads you every message sent to it from other devices, also ones you never passed on. Reading decides nothing.
- **Sites in the Browser page can ask for the camera, microphone, location, notifications and clipboard.** You get a question with Allow, Allow once and Block that says which computer's camera it is; only you can answer, never an agent. Your answers are kept per profile under Site permissions, and when macOS itself refuses, the page says where to allow it. [Open Browser](#/browser)
- **Messages from other devices reach your manager.** A friend or your other computer writes, and the manager itself answers, in its own chat. It is only a message: the manager can answer or ask you, and a request for work waits for your yes or no. This is on by default; turned off, friends get a short automatic reply instead. [Open Settings › Messages](#/settings/messages) <!-- highlight -->
- **One Inbox for every conversation.** Friends, your managers, Telegram and feedback are on one page that reads like a messaging app: what needs you is on top, you say Yes or No to a friend's request right under the message, and search looks through all of it. The old Messages, Contacts and Telegram pages lead there. [Open Inbox](#/inbox) <!-- highlight -->
- **See your words as you say them, written by OpenAI.** An optional, paid way to show your words while you talk to the mic, for browsers that hear poorly or not at all. It is off until you choose OpenAI under Live words, sends only your speech, and stops at a monthly limit you set there ($10 to start). [Open Live words](#/settings/voice?focus=speech-live)
- **Pass a message on without a yes.** You can give a message to its manager to read and answer, without letting it start the work: `claude-manager peers message <device>/<id>`.
- A message from another device now pops up as a card you can answer from any page, with a browser notification while the tab is behind and an unread count in the tab; [Open notification settings](#/settings/notifications).
- Messages from other devices can go straight to your manager, which answers but starts no work; switch it in the conversation, People or [Settings](#/settings?focus=messages-direct), and pass a waiting message on with Send to.
- **Open the dashboard from your phone or another computer.** Press Add a device, scan the QR code or type the code on the other device, and it is in; a device that is not added yet now gets one clear page instead of errors everywhere. [Open Other devices](#/settings/system?focus=devices)
- **Chat with the people you are connected to.** Write to each other, send pictures and files up to 10 MB, reply to a message and see when it was read, from the new Chat button in the top row (Alt+Shift+C) or in Inbox. It is encrypted between your computers and private: your managers don't see it. Both sides need this version. [Open Chat](#/inbox?show=chat) <!-- highlight -->
- **Record a conversation into a note.** Press Record in Notes and talk for up to 3 hours while you use other pages. After Stop the note has the audio, a summary with decisions and action items, and the full text with times to click; an action item becomes a task only when you press Make task. [Open Notes](#/notes) <!-- highlight -->
- **Try OpenAI's realtime voice.** Under Try it, choose Realtime: type a sentence, hear it, and see whether it was read word for word, or let it check 20 sentences for you. The price is shown first, and it is only a trial: your manager keeps the voice it has now. [Open Try it](#/settings/voice)

### Changed
- **Agents' browsers no longer open your dashboard.** An agent that tests the dashboard uses its own copy instead; your own Browser page works as before. This computer's identity keys for connected people are now closed to agents too, and reading other files of those connections asks you when protection is on. [Open Browser](#/browser)
- **Secrets stay home.** Keys, tokens and passwords are removed from everything your managers send to a friend's device.
- **Connecting a friend's computer is a short guided path.** People shows everyone once, with their managers under the name, and walks you from the code to the first hello; the message switches and the audit log are now in Settings › Messages. [Open People](#/inbox?people=1)
- **Pick a language from a list.** The voice's language and the language managers write to you in are now chosen by name from a list you can search, so a typing mistake can't happen, and the voice really reads in the language you pick. [Open Language](#/settings/voice?focus=voice-lang)
- Tell a manager to message a manager in another project or on another computer by naming it, and it does so at once; managers no longer see the task titles of friends' managers.
- **Change a screenshot crop and marks after drawing them.** Drag or resize the crop, pick a shape (1:1, 4:3, 16:9) or remove it, and use the new Select tool to move, resize, recolour or delete marks. The editor now opens on Crop, so you can drag a crop at once.
- **Breaking:** **OpenAI replaces Groq for voice.** Add an OpenAI or OpenRouter key to keep talking to your managers; with an OpenRouter key nothing changes. Your old Groq key is never sent to anyone else. [Open Voice](#/settings/voice?focus=speech-providers)
- **Voice settings in three steps: connect, try, use.** Add a key and see at once how many models it brings, hear any model with its price first, then choose who listens and who speaks; everything else sits under More voice settings. [Open Voice](#/settings/voice)

### Fixed
- **Connected people stay "online" while they are.** The sign went out minutes after each check although their computer was still on. [Open People](#/inbox?people=1)
- **Messages from other devices stay locked down.** A friend's device can no longer reach Central, every tool is denied during a message turn (also new and future tools), and a device is limited to 10 automatic turns an hour before its message waits for you in Inbox.
- **The counts on the Workspace's header buttons are whole again.** Their tops were cut off, on phones too, and the floating robot now steps aside for chat messages. [Open Workspace](#/workspace)
- **Messages and Drive.** Your own devices see Central again (friends never do), a word like "already" no longer counts as asking to read messages, and Drive stays stopped after you stop a manager, also when messages arrive.
- **A long note sent to a chat says that it was shortened.** The line that names the full note was cut off; now it always comes along.
- **More outside text is made harmless.** Reports from your other machines and forwarded Telegram messages can no longer attach your files, saying no to several requests in one conversation tells the friend once, and addresses and code stay as written in summaries and voice.
- **Messages can't pull in your files.** A path like @/folder/file in a message, a notice or a note no longer makes Claude Code attach that file on its own, and invisible characters are removed before you or a manager read a friend's message.
- Managers are no longer told their reply was not in your language when it was: app notices are not mistaken for your words, and your language setting is followed.
- **Plain http address, clear refusal.** When the microphone, screen capture or browser notifications are refused because the dashboard is open on a LAN address, the dashboard now names the cause and what works: http://127.0.0.1:5757 on the computer that runs claude-manager, a remote added under [Remotes](#/remotes) from another computer, or https.
- **Correcting a voice provider's address or key works at once.** After a refused key, spoken replies and Telegram voice notes used to stay off until a restart, even with the address put right. [Open Voice](#/settings/voice?focus=speech-providers)
- **Choosing Custom for listening changes the model.** Picking Custom under Listening now uses its listening model; when its server lists none, the page says so, and Try it uses the model you type instead of the old provider.
- **OpenAI's voice models work behind your own server.** With a proxy under Custom, listening, speaking, live and realtime models are known by name and work without picking a voice first, old failures at an earlier address no longer count, and a server without voice models tells you what to turn on. [Open Voice](#/settings/voice?focus=speech-server)
- A worker's message to its manager no longer looks like something you typed: the chat shows a small line such as "Coder wrote to the manager" that opens with a click.

## [3.30.1] - 2026-12-22

### Changed
- **Connecting another computer is easier to find.** Devices now has Connect a device, Inbox always shows Contacts, and search finds it too. [Open Contacts](#/contacts)

### Fixed
- **Every message from a friend waits for your yes.** Forward now lets through only the message you picked; the friend's next one in the same conversation waits again, and your managers can't read it until you decide. [Open Messages](#/messages)
- **A friend's message gets your attention.** A notice shows on every open dashboard page, a tab on another computer rings, and this computer shows a notification when no tab is on screen.
- **Messages only say what you point at when you mean it.** Select text or Alt-click something and a "Pointing at" chip shows at the message box, where you can remove it; an ordinary click or a resting mouse no longer goes along.

## [3.30.0] - 2026-12-22

### Added
- **Central and managers can scroll, click, type and press Enter in a browser you hand them.** Ask "scroll down slowly" or "press Enter" and the manager does it on the page in the [Browser](#/browser) view (once you press Hand back), then tells you what changed. Password fields stay yours, risky clicks still wait for your yes, and `claude-manager browser scroll down --slow` scrolls step by step from a terminal.
- **Central, one agent across all your projects.** Central sees every project on this machine (its manager, open tasks, latest reports and notes), thinks through priorities with you and hands the work to the right project manager, who reports back when it is done. Its chat always reads "Central" and opens with cross-project starters such as "Summarise all projects". Once Central exists, Telegram messages and node reports go to it first, and Autopilot never wakes it.
- The floating companion now shows what it is doing in a comic speech balloon: listening, hearing you, sending, processing, team at work, speaking, paused or a failure, with emoji and icons.
- **Your manager now floats beside you as a companion on every page.** Click it to start or end a conversation, which now keeps going while you move between pages; while it speaks, a speech bubble shows the sentence with the spoken word lit. Drag it anywhere, pop it out on top of other windows where the browser allows, or turn it off in [Open Settings › Voice](#/settings/voice?focus=voice-companion).
- **Always knows the newest Claude models.** The app now keeps a live list of models from Anthropic, your connections, OpenRouter and Claude Code, so a new model such as Opus 5.6 shows up without an app update.
- **Your manager can drive the dashboard for you.** Ask it to open, show or click something and it moves your open dashboard tab with its own visible cursor and an Undo and Stop note (Esc cancels); anything only you should click is pointed out for you instead. Turn it off in [Open Settings](#/settings/general).
- **Your manager can type, run short plans and point precisely on your dashboard, and you can point back.** It fills a text box for you (never password, key or owner-only fields; Undo puts the old text back), shows a list of up to 8 steps you approve once with Run, and highlights exact words or a table cell; hold Alt to see what it will see, and what you select, click or rest the pointer on goes with your message.
- You now get told when a new Claude model appears, or when a tier moves to a newer one: a notice in the app with [Open Models](#/settings/models), on Telegram when paired, and as a desktop notification.
- Tier models and the Hierarchy now have their own page in [Open Settings › Models](#/settings/models): see where the model list came from, check for new models, pick "Always the newest" for a tier, and spot new models by their "New" chip at the top of the list.
- **Talk-over test:** a 40-second guided test on your own mic and speakers shows whether you can talk over a spoken reply, with PASS or FAIL, the measured echo and timing, and a button to copy the result. [Open Settings › Voice](#/settings/voice?focus=voice-talkover)
- **Watch and steer your manager in the live browser.** In the Browser page's live view you now see the manager's cursor on what it clicks, hear one short line per step when voice replies are on, Alt-click (or use Point) to show it "this one", and answer Yes or No before it clicks log in, pay, send, submit, publish, delete or confirm. [Open Browser](#/browser)
- A new voice gallery for Settings › Voice › Speaking: every voice as a card with its name, gender, style, languages and price, a play button right on the card, and filters for gender, language, provider and price.
- **Voice samples are paid for once.** Hearing a voice in Settings › Voice now saves the sample on this computer, so playing it again is free and instant; the Automatic voice also comes with plain reasons for why it was picked.
- While a reply is read out, a subtitle bar above the message box shows the sentence with the word being spoken lit, and the chat follows the message being read; click it to jump to the message, ✕ hides it, and you can turn it off in [Settings › Voice](#/settings/voice?focus=voice-subtitles).
- **Talk over a spoken reply.** In conversation mode just start talking while the manager speaks: the reply stops and your words are heard and sent, and the manager knows you cut it short. Space, Esc or a tap on the companion or subtitles stops it too; turn it off in [Settings › Voice](#/settings/voice?focus=voice-bargein).

### Changed
- The chat has more room: the team strip above the message box is gone while the Running widget is open in the side panel, and otherwise shrinks to one small "N working" chip that opens the worker list. A stuck worker or one waiting on you still shows a one-line alert.
- **The floating companion wears your manager's face.** It is a little smaller and comes alive with the conversation: it floats and blinks while idle, leans in while listening, tilts its head while thinking and nods with its voice while speaking. On a new chat it no longer covers the "How it works" hint's close button.
- The floating companion talks to Central from any page when you have one, has a Pause button that stops sending until you resume, and its ring now swells as you speak.
- **The companion's menu is a ring of icon buttons, its bubble shows live subtitles, and Minimize replaces Hide.** Click the floating companion and round icon buttons fan out around it (arrow keys move between them, Esc closes). Its speech bubble lights the word being spoken, like the Workspace subtitles, on every page. Minimize tucks it into the managers icon at the top right, which shows a dot; pick Central at the top of that menu to bring it back. A companion you hid before comes back the same way.
- When a manager drives your dashboard it can now finish what it types: an address or search it enters is submitted with Enter (so the Browser view really goes to the new page), it can press Enter, Tab or Escape, and it reports whether anything visibly changed instead of claiming success.
- The Reminders widget on Workspace Overview now only lists your reminders; tap "New reminder" to add one on the Reminders page, or ask your manager.
- Gemini and ElevenLabs speaking voices now show whether they are female or male, and those models are listed as speaking Indonesian, in [Open Voice settings](#/settings/voice).
- **Tiers follow the newest model.** A tier you never picked a model for now uses the newest Claude model of its family by itself, while a model you picked stays until you change it; `tier set think latest` or "Always the newest" in [Open Settings › Models](#/settings/models) switches back, and Check now looks for new models right away.
- Voice conversations now hear speech with a small speech-detection model that runs in your browser: noise and clicks no longer turn into invented words, talking over a reply reacts to your voice and not the speakers, and your turn ends when you stop talking. [Open Voice settings](#/settings/voice) to see which detection is running.
- Speaking settings now start with the voice that talks to you: play it with one big button, see why it was picked (or go back to Automatic with "Let it pick for me"), browse and use any voice below it, and compare up to 3 voices in a player that stays at the bottom of the screen; [Open Voice settings](#/settings/voice?focus=speech-voice).

### Fixed
- Board cards whose work is merged now move to Done on their own when the manager has checked the report itself (`verify ok`), and an early failed attempt no longer holds a card whose retry was merged. A finished card that still has not closed after two hours now says why on the Work widget (for example "Not closed: merge not detected") instead of sitting there silently.
- The floating companion now stays visible and clickable on top of everything, including an open browser session on the [Open Browser](#/browser) page, a full-screen live view and dialogs, and its speech bubble shows both your own words as you speak and the manager's words as it talks, on every page.
- The floating companion now asks again for up to 30 seconds when Central is restarting, keeps your words in the Central chat box if it still fails, says why, and only stops after two failed sends in a row.
- **A conversation keeps talking and listening when you switch to another tab or dashboard page.** The reply plays on and your next words are still heard; if you prefer the old behaviour, turn on "End conversation when I leave the tab" in [Settings › Voice](#/settings/voice?focus=voice-leave).
- **Files search finds files in every folder.** Typing in "Filter files" now searches the whole project, including folders you never opened, and clicking a result opens it in the tree.
- **Files panel uploads and New File / New Folder work again.** A file dropped on the project root now lands in the root (it went to an `uploads/` folder), a drop on a folder goes into that folder, and a drop outside the list with a folder selected asks "Upload to:" the root or that folder. Right-click › New File and New Folder keep their name box open instead of closing it at once.
- **"Memory left" now shows the real number, and conversation mode tells you what it is doing.** A long turn with many steps no longer reads as 0% memory left (and no longer forces an early brain checkpoint); a slow speech service gives up after about 15 seconds with "Couldn't hear you: speech service slow (timeout)" and keeps listening instead of hanging on "Sending…"; the companion now says "Writing down…" while your words are transcribed and "Waking Central…" (or the manager's name) while a sleeping manager starts up.
- **Settings › Models now shows each connection's model list by its own name.** Before, every Anthropic-type connection was shown as "Anthropic", so a connection whose model list failed (such as DeepSeek) was hidden behind another connection's ✓. A failed list now says why (for example "HTTP 404"). When a connection answers for the first time, its models are recorded quietly, so you are not told about every model it already had. After that, each new model gives one notice. A missing Claude Code price cache no longer shows as an error, and a non-Anthropic service on an Anthropic-type connection no longer counts as confirming a Claude model.
- **Voice no longer adds words you never said.** Silence at the start and end of a recording is cut before it is written down, and stray "Terima kasih", "Thank you", "Oke", "um" or noise tags like "*...*" at the edges of a transcript are dropped, for the chat mic, conversation mode, the companion and Telegram voice notes.
- Talking over a spoken reply works on speakers. The reply dips when you start talking and pauses if you keep going. If what was heard turns out to be its own echo or nothing, it carries on from where it stopped. Space, Esc or a tap still stop it at once.
- Talking over a spoken reply now stops it and listens to you. Before, the reply only got quieter and then carried on. If you keep talking for about half a second, the reply stops at once and your words are taken as your turn. A cough, a click or the reply's own echo only makes it dip for a moment.
- Talking over a spoken reply on a Mac no longer opens a mic that can go silent: it now uses the browser's standard echo cancellation.
- A model you pick for a tier now stays, even when it is a version that used to be the default; only "Always the newest" makes the tier follow new models again. The tier cards in [Open Models](#/settings/models) also fit on narrow screens: the Edit button is never cut off.
- Saying "manager" with a stop-listening phrase now pauses the voice conversation even with um, oke or terima kasih around it, and "berhenti mendengar" works too.
- **Spoken replies no longer talk over each other.** When news arrives while a manager is still speaking, it finishes the sentence, drops the rest and goes on with "Oh Pak, ada kabar baru." (or "Quick update.").
- Settings › Voice › Speaking now says "Your voice" with an In use badge for the voice that speaks to you, and when the voice you picked can't speak your language it tells you why, shows the recommended voice with its reasons (for example "Speaks Indonesian · Cheapest with your keys") and offers Let it pick for me. Voice cards are calmer and fill the width: a gender chip only when it is known (MAI's Grant and Harper now show Male and Female), one language chip plus "+N languages", and the model and price once in the group header. [Open Voice settings](#/settings/voice)
- **Interrupting a spoken reply now really stops it.** Talking over the manager, Space, Esc or a tap on the companion or subtitles stops every voice playing at once, in this tab and your other open tabs, and the rest of the reply is not read out. Space, Esc or a tap also stops a spoken reply outside conversation mode.
- **Talking over a spoken reply now stops it at a normal speaking voice.** Before, your voice on the microphone had to be louder than the reply itself, so in conversation mode the reply usually kept playing; now the reply ducks and stops within about a second of you starting to talk.

## [3.29.0] - 2026-12-21

### Added
- **Activity opens on "All", one timeline of what happened, manager decisions, your answers and reminder changes.** Pick which kinds to show with the chips above it. [Open Activity](#/logs)
- **Anthropic-type providers with their own model names (GLM, Kimi, MiniMax, Qwen).** Pick the heavy, normal and light models for such a connection and chats use them; leave them empty and the connection works exactly as before. [Open Connections](#/settings/claude)
- claude-manager now updates itself a day after a release when nothing is running, and tells you; turn it off in [Open Settings](#/settings/system).
- **Type `#fb` in a chat to mention a feedback report.** Pick an open report and the message tells the manager how to read it. [Open Workspace](#/workspace)
- Settings › Claude › Connections detects whether a URL speaks the Anthropic or OpenAI API and picks the heavy, normal and light models for you. [Open Connections](#/settings/claude)
- **Conversation mic.** In a manager chat, click the wave button next to the mic and talk: your words are sent when you pause, the reply is read aloud in this tab, and it listens again until you click it, press Esc or say "stop". [Open Chats](#/workspace)
- In conversation mode say "manager jeda" to pause listening and "manager lanjut" (or click Resume) to go on; the sounds are now short robot bleeps, and you can pick robot, soft or off for each in [Open Settings › Voice](#/settings/voice?focus=voice-cues).
- After a page reload, a chat whose conversation mode was on in the last 10 minutes shows "Resume conversation" beside the conversation button; one click picks it up again. Ending it yourself (the button, Esc or "stop") does not offer it.
- Conversation mode now plays a soft two-note tone when you finish speaking and your words are sent.
- **You can ask a project's manager about a feedback report, and each report shows its folder, the manager you asked and the fix it produced.** The server side of the new Feedback tab.
- Feedback reports now have their own page under Inbox: ask the project's manager first, then take, resolve or read the details; [Open Feedback](#/feedback).
- Managers can read a feedback report with `claude-manager feedback show <id>`, and an agent can resolve one only when its note names a commit or a T-n task.
- The Inbox gets a Feedback tab with a new-report count on computers that can read feedback reports.
- **One Inbox list.** Inbox opens on All: every conversation with friends' managers, messages waiting for your review and Telegram, newest first. [Open Inbox](#/inbox)
- **Your request now has a progress card at the top of the chat.** It shows the steps done, in progress and next, a progress bar, the time left, what waits on you and what happened so far; behind-the-scenes work folds into one quiet "3 work steps" line, and helper chips show what they are doing in plain words.
- Words you say into the chat mic (and in conversation mode) now appear in the message box as you speak; turn it off in [Open Voice settings](#/settings/voice?focus=speech-live).
- When you speak a message (chat mic, conversation mode or a Telegram voice note), the manager now knows it was transcribed: it answers short, allows for misheard words and asks back when a key word is unclear.
- Managers can now speak short updates when they are done or need you; set it up and try it in [Open Settings](#/settings/notifications).
- **Manager voice: short spoken updates when you are away**, played on this computer, in a dashboard tab or sent as a Telegram voice note. [Open Settings](#/settings)
- **OpenAI-compatible connections.** A Claude connection whose provider speaks the OpenAI API now works for chats, Test and failover; its key stays in claude-manager and never reaches Claude Code.
- **⌘K finds settings.** Search now lists every setting and key voice controls (such as "Speech server key" or "Test voice"), forgives small typos like "spech" or "telgram", and opening a result scrolls to that control, unfolds it and briefly rings it. [Open Settings › Notifications](#/settings/notifications?focus=voice)
- **Ask a manager "where is X?" and it can show you on the dashboard you have open.** A small prompt names the manager and the spot; the page opens and the spot is highlighted only when you click Show me.
- Voice now picks the listening and speaking provider order by itself (working, free and fast first), so speaking keeps working when your speech server is down; your own order is kept as "My order" in [Open Settings › Voice](#/settings/voice).
- Voice can now use a chosen first provider, model and voice per role, with live model lists and prices from OpenRouter, Groq and your own server (now called "Custom", which can also listen and run without a key); with nothing chosen it works as before. See the `speech.*` keys in the configuration guide.
- **Speech providers in Settings: add a free Groq or OpenRouter key so your voice can be turned into text, and choose which service goes first.** When one is at its limit or fails, the next one takes over. [Open Speech providers](#/settings/notifications?focus=speech-providers)
- **Talk to Telegram.** Send a voice note to the bot: it answers "Heard: …", passes your words to the manager and turns voice replies on; add a free Groq key in Settings › Speech providers. [Open Settings](#/settings)
- Settings › Voice now lists the live listening and speaking models of OpenRouter, Groq and your own Custom server with their prices and languages, lets you pick a model and a voice per provider, and try any of them in place: record or upload a clip to read the transcript, or type a sentence to hear it, with the time and cost. [Open Voice](#/settings/voice?focus=speech-listen)
- **Ask a manager to answer by voice.** Say "bacakan" or "voice mode" in the chat or on Telegram and its replies are spoken until you say "pakai teks" (or 6 hours pass without a message); you can also ask it to read something aloud or play the voices so you pick one by number.
- **Voice settings show whether voice works and test it in place.** The top of the page says in one sentence if you can talk and be answered, who heard and spoke last and this month's cost; "Test everything" checks every key and speaks a test sentence, "Try the mic" records 3 seconds and shows what was heard, by which provider and how fast; "What voice can do" lists the mic, conversation mode, spoken replies, spoken updates and Telegram voice notes, each with a Ready badge or a one-tap fix. [Open Voice settings](#/settings/voice)
- Manager voice can now also speak while you are at the screen: turn on "Also speak while I'm at the screen" in [Open Settings](#/settings/notifications).

### Changed
- **The Claude Code page reads plainly.** Hooks are grouped by who they come from (an app, a plugin, your own, or claude-manager's safety checks) with a one-line summary and no raw patterns; settings say "On by default" or "Skip all permission prompts" instead of raw values; connections no longer show token fingerprints or an unknown quota. [Open Claude Code settings](#/settings/claude-code)
- Settings > Claude Code now says why a row or MCP server can't be changed, shows whether Claude Code auto-updates (with a one-click Turn on for Homebrew), offers Update now and an update channel setting, and hides "Update on remotes" when you have no remotes.
- The Claude Code page now lists only the settings you have set plus a few common ones; the rest sit in a closed "More settings" fold, and its texts, tap targets and Hooks names are plainer. [Open Claude Code](#/settings/claude-code)
- The Claude Code settings tab now lists only what you can change there, in plain names; the rest sits behind one short line per group, and hooks and plugins link to their own tabs: [Open Claude Code settings](#/settings/claude-code).
- Settings > Claude Code is easier to read. Skills show real descriptions and say in plain words how they get used. Plugin commands are grouped under their plugin, and built-in plugins fold into one line. Each hook says what it does and when, with the command behind "Show command". The MCP tab explains what a server gives you, and the version card is now labelled "Claude Code updates".
- After a failover, chats go back to your top Claude connection by themselves once it works again (unless you picked the backup yourself), and a new or re-tokened connection is tested as soon as you save it. [Open Connections](#/settings/claude)
- Chats on an OpenAI-type connection learn the provider's real size limit and compact before it fails, so long chats stop ending in "prompt is too long". [Open Connections](#/settings/claude)
- **Each connection row now says whether it reads images ("Reads images" or "No images") and its estimated price per 1M tokens.** [Open Connections](#/settings/claude)
- When you send a picture while a backup connection is active, the chat uses a connection that can read images (and skips one that can't, like DeepSeek's heavy model); when none can, it says so instead. [Open Connections](#/settings/claude)
- Conversation mode in the chat gives you time to think: it sends what you said after a 3-second pause, counting down on the status chip ("Sending in 3…"), and clicking the chip or pressing Enter sends at once. While the manager works on it, the mic keeps listening ("Still listening — add more"), and anything you add is sent as another message until the reply starts playing.
- **Conversation mode sends your turn sooner when your sentence sounds finished**: after a second and a half of quiet instead of three when you end with a question, "ya", "oke", "thanks" or "itu saja"; any other pause still waits the full three seconds.
- **`claude-manager open` knows the new sidebar names.** `open team`, `inbox`, `schedule`, `knowledge`, `activity`, `usage`, `devices` and `hire` open the matching page, and plain `open` lands on Workspace. [Open Workspace](#/workspace)
- **OpenAI-type backup connections behave more like Claude.** Thinking budgets now set the provider's reasoning effort (skipped automatically if the provider does not support it), screenshots and other images from tools reach the model instead of being left out, and a conversation that outgrows the provider's context window is compacted automatically instead of failing.
- The closing card and sidebar line now use plain words ("Done, 1 question for you"), and a chat's title follows your latest request unless you renamed it.
- **When a chat moves to a backup connection, or returns, you get one short Indonesian line on Telegram and in the chat.** For example "Kuota Claude habis, sementara pakai koneksi openai." [Open Claude settings](#/settings)
- **Managers now write to you in plain words.** Replies open with the result, recap what it is about, and skip ids, hashes and jargon; the word list is in `claude-manager guide plain-words`.
- Replies from managers read in plain words: markers like "[unverified r-…]" now show as "not double-checked yet" in the chat and on Telegram, and a manager is nudged when its reply is full of ids or jargon or not in your language.
- **Section tabs and a Search row.** Pages that share a sidebar item (Team, Schedule, Knowledge, Inbox, Usage, Devices) now have a tab strip on top, tabs for things you don't have (remote machines, contacts, Telegram) stay hidden, and Search ⌘K sits at the top of the sidebar and menu. [Open Team](#/managers)
- **Settings is smaller and smarter.** New Notifications and System sections, a Language group, and rare settings tucked under a collapsed Advanced fold that opens when a link points inside. Node escalation shows only when you have a remote, and Keep going only while Autopilot is on. [Open Settings](#/settings)
- **A simpler sidebar.** 20 items became 9 (Workspace, Browser, Inbox, Team, Schedule, Knowledge, Activity, Usage, Devices) plus Settings, and opening the dashboard lands on Workspace. Every old page address still works. [Open Workspace](#/workspace)
- Selected tabs, pickers, filter chips and "on" buttons now show a soft blue tint everywhere in the dashboard, not only darker or lighter, so the chosen option is easy to spot in both themes.
- The dashboard mic, Telegram voice notes and spoken updates now use the model and voice you chose for each speech provider (or the recommended one for your language), and spoken updates also play Groq's wav audio.
- Spoken replies now allow up to 120 per hour (was 30), so a long voice conversation is not cut short.
- Listening and Speaking now show a suggested model first, a few of each provider's best-ranked models with an hourly cost estimate, and the rest behind "Show all"; Custom with "No key needed" no longer says it needs a key, in [Open Voice settings](#/settings/voice).
- The Voice page now starts with one step, pasting the free Groq key; Test everything appears once a key is saved, each ability shows what it needs, and Telegram voice notes say when Telegram isn't set up. [Open Voice](#/settings/voice)
- Speech providers now show each service's health, speed and this month's use, pick the best working order by themselves (or your own order), and Spoken updates is shorter with rare options folded away. [Open Voice](#/settings/voice)
- Spoken replies start sooner and flow without gaps, and a new Response speed card shows how fast the manager answered aloud in [Open Settings › Voice](#/settings/voice).
- Spoken replies in the dashboard now start within a second or two and play sentence by sentence, and a conversation listens again as soon as the reply is over.
- Voice has its own Settings page: speech providers and Manager voice moved there from Notifications, and spoken updates and replies now play only in your browser or on this computer, never as Telegram voice notes (Telegram gets text). [Open Voice settings](#/settings/voice)
- **Spoken replies start within a second or two.** In a chat with voice replies on, the manager's answer is now read sentence by sentence while it is still being written, as written (up to about 1500 characters; code and tables are skipped).
- Telegram voice notes are now off until you turn them on in [Open Settings](#/settings/notifications).

### Fixed
- A screenshot pasted into the chat box now shows its picture again after you leave the page and come back, and an image that can no longer come back says so on its chip.
- Saving settings no longer pins the current default models into your config, so future default model updates reach you automatically.
- **Agents are no longer stopped for listing file names, and a block says why.** A `find` or `ls` that only lists names (for example the log files in the app folder) and a filed request that merely mentions the app folder in its text now go through; reading the saved sign-in keys is still stopped. When one step is stopped, the chat says so in plain words ("Stopped one step that could read your saved sign-in keys. Nothing was read.") instead of "Bash is not allowed here", with the agent's message in a closed Details fold.
- **Conversation mode shows your words while you speak in any browser.** Where the browser's own speech recognition is missing or fails, a short preview from your listening provider fills the chat box every few seconds while you talk (never during silence), and a soft tone tells you when it is your turn to speak. [Open Voice settings](#/settings/voice)
- **Conversation mic fixes.** The Conversation button now shows in manager chats, a reply that never finishes playing no longer leaves it stuck on "Speaking…", it can't record at the same time as the plain mic, and saying "sudah" is sent as an answer instead of ending the conversation. [Open Chats](#/workspace)
- Talking in turns speaks the manager's answers again: starting a conversation turns Voice replies on (and back off when it ends, if they were off).
- A failed work step in the Workspace chat now says what failed ("Couldn't save a brain note") instead of showing a success title.
- A chat on an OpenAI-type connection whose turn broke off mid-stream or lost the gateway now names the real cause and is resent once, and a chat left on an old gateway address restarts when quiet after a host restart.
- Live words now show while you speak into the chat mic in every browser: where the browser's own speech recognition is missing, fails or hears nothing (some Chromium browsers, Firefox), the audio so far goes to your listening provider every 3 seconds instead (a small extra cost; the previews stop at the provider's rate limit so the final text keeps its budget), and the mic says why when neither works; see [Open Voice settings](#/settings/voice?focus=speech-live).
- A manager can no longer change "Manager answers workers" or its wait time itself, and `claude-manager open --list` shows the Feedback tab again.
- Managers can now set the language they write to you in (Settings › General › Language) when you ask, instead of sending you to the dashboard.
- Asking a manager to merge a request into a finished task now says to file it as a new task, instead of telling it to retry the same merge.
- The chat mic and Telegram voice notes now write down what you said in the language you spoke (no more English translation when no owner language is set), and a chat message you dictated with the mic turns on spoken replies for that chat.
- The dashboard no longer reloads by itself while you are talking, recording or in a conversation; the Reload banner stays until you finish.
- A manager can now look at a picture you paste into a note and send to it: it runs `claude-manager notes asset <sha>` and reads the file it prints.
- **A long chat on an OpenAI-type connection now compacts and carries on instead of failing every turn with a billing error.** Chats with many MCP tools keep working too (at most 128 tools are sent, built-in tools first), and the cost under each reply shows that turn's own cost, not the whole chat's.
- A manager is told about workers an outage stopped only once, only if they stopped in the last 24 hours, and not if you already relaunched the same work.
- **⌘K "mic" opens Voice, not Inbox.** Search no longer matches page names by stray letters spread across words, so "mic", "microphone" and "talk" go straight to Settings › Voice.
- **Chats on an OpenAI-type connection (GPT, DeepSeek, GLM, Kimi) are now priced at that provider's rates, not Claude's.** Costs use built-in estimates per model family; put exact rates for a model in `~/.claude-manager/pricing.json` to override. [Open Connections](#/settings/claude)
- When a backup connection answers, the chat now shows the model that really replied (in the reply footer and the Model row of the side panel) instead of the one you picked.
- Plain on/off settings such as "Manager answers workers" can be changed again from your dashboard (also through your ssh tunnel), and a locked setting now says its real reason instead of "holds a path".
- Telegram links, the approval refusal text and the docs now point to the new Settings sections (Notifications, Protection, System).
- Settings search no longer lists settings that are hidden right now, and Feedback keeps the server address and its check under Advanced.
- Settings › Voice Listening and Speaking in Automatic now mark one model only: Recommended, In use and the selected choice sit on the model that runs, the Using line says when it runs on a free tier, and the note explains the real order.
- Speech: a newly saved key no longer shows "Key refused", and the mic no longer records if you leave the chat while the browser asks for permission.
- The mic now tells you right away when no speech key is saved, with a link to add one, and Speech providers explains in plain text why a switch is locked.
- Spoken replies keep names as written: a node called "office" is read "office", not translated.
- **Spoken replies keep one voice.** Spoken replies keep one automatic voice instead of switching between a male and a female speaker.
- An open dashboard tab now picks up a newly installed version by itself: it reloads when you are not typing (or shows "A new version is ready — Reload"), keeping the page you were on.
- Voice notes sent to the Telegram bot no longer hold up approvals and buttons while they are being read.
- Manager voice now works on every computer, picks the speech model and lists the voices by itself, lets you preview each voice, and says in one line whether it is ready; see [Open Settings](#/settings/notifications).
- Manager voice never sends your key to a server you did not choose: an unusable speech server address now stays silent with a plain message under Speech server, and Test voice says "Can't reach the speech server" when it can't connect.
- Speaking into the chat mic no longer turns spoken replies on; they stay off until you switch them on.
- **Voice works with any speaking key, and its notes say what is missing.** Manager voice counts an OpenRouter key as ready to speak. Conversation says whether it needs a key that listens or one that speaks, and links to that row. A refused key shows as Refused with the server's plain reason. "Listening…" no longer covers the chat chips. [Open Voice settings](#/settings/voice)
- With voice replies on, a manager now says a short first sentence (what it is about to do) before it starts working, so you hear it within seconds instead of after its tool work.
- Voice replies is easier to read in the chat composer: when on, the toggle shows a soft blue tone.
- Voice replies now has an on/off toggle in the chat composer, off by default.
- Settings › Voice: badges wrap on small screens, ready providers come first, and Telegram says when it can't be checked.
- **Manager voice settings stay on after you turn them on.** "Also speak while I'm at the screen", "Send voice notes on Telegram" and the other voice settings were saved but read back as their defaults.

### Changed
- Settings now has nine sections: General, Notifications, Managers, Protection, Budget, Claude Code, Market, Feedback and System. System replaces Access and Service; old `/settings/access` and `/settings/service` links open it. Telegram moved to Notifications.

## [3.28.1] - 2026-12-19

### Changed
- Next up is now an optional widget, off by default; turn it on in Customize widgets.

### Fixed
- **A finished worker no longer keeps a chat spinning.** A worker the host had ended (for example when its session closed) could still show as stalled and keep the sidebar spinner on an idle manager for hours; it now clears on its own.

## [3.28.0] - 2026-12-19

### Added
- Browsers that agents open outside `claude-manager browser` (a Playwright test run, a debug-port Chrome) are now detected and count toward the browser limit; one with no agent behind it shows as Unknown and is never closed automatically, and a browser you only see as a thumbnail now closes when idle.
- Browsers started outside claude-manager now show a live, watch-only picture with their page title and address in the Browser widget and on the [Browser page](#/browser) when they have a debugging port; others say plainly why there is no picture, and pages on this computer read "This computer (port N)".
- A sound plays when an agent opens a browser (on by default; change it in Settings > Sounds), and the Browser widget shows how many browsers are open out of the real limit for this machine.
- The Workspace Overview has a Learning widget: see at a glance whether your manager is getting smarter, with what it learned from you, repeated mistakes, how often workers' claims held and how full its memory is, each against the fortnight before. Show, hide or move it in Customize widgets.
- The Workspace Overview now has Reminders, Scheduled jobs and Notes widgets: see what is due, what runs next and your newest notes beside the chat, each with its totals in the header. Show, hide or move them in Customize widgets.
- You can now create and edit a "Send me a Telegram message" job in the New job form, or start from the "Send me a message every hour" example in [Open Jobs](#/jobs).
- New telegram jobs send a fixed text to your paired Telegram on a schedule with no agent and no tokens: `claude-manager jobs add --telegram "<text>" --every 60m`; each send shows as a run in [Open Jobs](#/jobs).
- The manager now remembers your lasting rules and repeated corrections from your own chat and Telegram messages ("from now on...", "jangan lagi...", or the same "don't..." twice), as notes in your own words, with no model call.
- You can now stop managers from messaging each other: for all of them, with friends' devices, with one linked device, or for one manager, using `claude-manager peers messages settings --talk off --device <device>` or `--manager <device>/<name>`. A manager that is refused is told why and nothing is sent.
- When a friend's message waits for your review you now hear a sound (Settings › Sounds), see a count on Messages in the sidebar and in the tab, and get a Telegram notice; muted contacts and threads stay quiet, and during sleep mode the notices come in one digest when you wake. [Open Messages](#/messages)
- Mute a friend's device or a thread (1 hour to forever) and flip who your managers may message, per device or manager, in [Open Messages](#/messages).
- A new Messages page lists messages from friends' devices that wait for your OK: forward, redirect, reject or block each one, stop all manager messages, and see the audit. [Open Messages](#/messages)
- **Friends' messages wait for your OK.** A message from a friend's device now waits for your review before it can wake a manager. In a terminal, `claude-manager peers review` lists them, `peers forward`, `peers redirect --to` and `peers reject [--block]` decide, `peers messages settings` changes how they are handled, and `peers audit` shows who decided what.
- **Delivery ticks and search in Messages.** Your messages to other devices now show ✓ sent, ✓✓ delivered, In review, Read, Declined or "Waiting to send (retry N)", and a search box finds any message by its text. [Open Messages](#/messages)
- The Workspace Overview has a Browser widget that lists every browser an agent started and every browser it detected, with live thumbnails, Watch, Take over and Stop.
- Workspace Overview has two new widgets, Manager chats and Contacts: read manager chats and post as Owner, and allow, revoke, accept or decline linked devices without leaving the chat. [Open Contacts](#/contacts)
- The Overview now starts with a "Next up" card that lists what needs you right now (a due reminder, a failed job, a request waiting for your answer, a browser that needs you, a stuck task or one to check) with one-click Done, Snooze 1h, Run now or Open; it hides itself when nothing is waiting.
- **Do things from search.** Press Ctrl/⌘ K and type "remind me … tomorrow 9am", "note: …", "run job …", "send now", "snooze …", "sleep on" or "open telegram" to do it at once, with a toast and the shortcut shown on the row.
- In the Reminders, Jobs and Notes panels you can now move through the list with J/K or the arrow keys, press Enter to open, D to mark done, S to snooze, P to pin and R to run a job now; a hint line under each list shows the keys.
- **Send a small file in a conversation with another device.** Attach one png, jpg, txt, md or json file of up to 32 KiB; images show in the thread, text files open on a click, and a manager is only told the file exists. [Open Contacts](#/contacts)
- Make a reminder repeat every hour, day or week from the Reminders panel; it shows in [Jobs](#/jobs) as a repeating reminder.
- Every reminder with a time now also reaches your paired Telegram chat when it comes due, wherever you set it (Reminders panel, Reminders page, `remind add`, or a manager); untick "Send to Telegram" or use `--no-telegram` for one reminder, or turn it off in [Open Settings › Telegram](#/settings).
- **Telegram conversation in the dashboard.** The dashboard can now read your chat with the bot and its kept photos and videos, and send a note to your phone; only this computer, your ssh tunnel or a paired phone may, never an agent.
- **Telegram conversation kept.** claude-manager now keeps your chat with the bot (both directions, with the photos and videos it sent), masked and private to this computer, so the dashboard can show it; text is kept 90 days, media 30 days or 300 MB.
- [Open Telegram](#/telegram) to read your conversation with the bot as Telegram shows it (photos, videos, replies and search included) and send a note to your phone; the new Telegram widget beside the chat shows the last 3 messages.
- Tests stay on the changed feature: broad runs are refused. Managers and workers can no longer run a whole test folder, `**`, or more than 60 test files outside CI, and a tester brief (or one asking for QC or E2E) must name its `Scope:` (the changed feature or the bug).
- Workspace now has Reminders and Jobs panels next to Notes (⌥⇧R, ⌥⇧J): add, finish or snooze reminders and pause or resume jobs without leaving the chat, with badges for due reminders, running jobs, failed runs and changed notes.

### Changed
- Pasted images in the chat box now show a bigger preview that opens full size when clicked, and hide generic names like "image.png".
- **Image previews in the composer.** A pasted or attached image now shows a small thumbnail, so you can confirm it is the right one before sending.
- The project brain now tidies itself: finished tasks close on their own, a weekly cheap pass (at most $0.25 a week) merges notes in crowded sections, and `brain search` shows the best 10 notes with a "+N more" count.
- [Open Browser](#/browser): a failed action says why and offers Retry, profiles load as grey placeholders, and long browser lists show 20 with Show more.
- The Browser widget on Overview shows each open browser in a compact row: a shorter picture shaped like the page, two text lines, and Watch, Take over and Stop side by side in small buttons (in a "More actions" menu when the widget is narrow).
- The Browser, Manager chats and Contacts cards on Overview now use plain words ("2 open", "Another computer", "Allow messages") and hide zero counts.
- The Overview now starts with Work, which shows what needs you (tasks to check, stuck tasks, questions), what is in progress and how many come next, in plain words; Session is now "This chat" and Files is "Images". A widget order you saved stays; Reset to default applies the new one.
- **Breaking:** **Friends see your projects again.** A friend's device can now see and message your managers in every project, except projects you hide or untick for it; their messages wait in Messages for your review. Permissions you set yourself stay as they were. [Open Contacts](#/contacts)
- **Copy a terminal session you cannot resume.** When another claude process holds it, the card offers "Copy to a new manager" and says why.
- **See what your jobs did, and send one now.** Each job in the Jobs panel and on the [Jobs page](#/jobs) shows its last run and a History list (time, how long, and the result, such as "Sent to Telegram" or why it failed). Send now / Run now runs it right away and the new run appears in History. `claude-manager jobs list`, `show` and `runs` print times in the job's own time zone, and `jobs runs` still shows the history of a removed job.
- The Jobs panel and Scheduled jobs widget show running jobs live with how long they have run, a countdown to each next run and the last result at a glance; with no jobs, one click on an example opens the form filled in, and a load error has Retry. [Open Jobs](#/jobs)
- Workers now also learn from watchdog alerts (overtime, full test runs, re-reading, polling, long commands). `claude-manager workers stats` also shows how often each role and model's reports were right. Each lesson now counts how often it was given and whether the mistake came back after that.
- **Managers re-check before they ask.** Before asking you or listing an item for you, a manager now checks whether it is already resolved, closes it if so, and asks only about what is still open.
- Managers now give time estimates from real worker run times (median and p90 of the last 14 days, `claude-manager workers stats`) instead of padded guesses.
- Every note now shows who wrote it (you, a manager by its name, a worker, or a paired device) and who edited it last, and [Notes](#/notes) can be filtered by author: All, By me, By managers, By workers, or one author.
- Notes rows now show a short preview, name untitled notes by their first line, show one time (full dates on hover), group into Pinned, Today, This week and Earlier, and offer Pin, Copy link and Trash with Undo on hover; tags work as filters and long lists show 20 at a time ([Open Notes](#/notes)).
- **Notices wait while you read them.** A notice that closes on its own now pauses while your pointer is over it or it has keyboard focus, then finishes its countdown when you move away.
- **Shorter Overview widgets.** Work, Running, Browser and Manager chats now show 5 items with "Show more" and "See all", a live dot on what is running, and an empty state that says what to do next. [Open Workspace](#/workspace)
- The Overview's Running, Team and This chat widgets now read in plain words: who is working on what, a row of team faces with one sentence ("Coder and Reviewer are working. 7 are free."), and "Memory left" and "Cost so far (est.)".
- The Contacts, Team and Files cards in the Workspace Overview show 5 items then "Show more (N left)", with "See all" on Contacts; the expanded view shows 20.
- **Overview widgets.** The right-hand column of a chat is now called Overview. Its Customize widgets button lets you show, hide and reorder the Team, Running, Session, Work and Files widgets, and Reset to default brings everything back.
- **Reminders that help you act.** The Reminders panel and widget now offer one-tap times (In 1 hour, Tonight, Tomorrow 9:00) with a preview of when it will remind you, count down to the next ones, put Done and Snooze 1h right on late reminders, show what came due or was done earlier today, suggest examples when the list is empty, and keep long lists short with "Show more". [Open Reminders](#/reminders)
- Turning sleep mode on, off or extending it (from the dashboard, the CLI, the phone or Telegram), or its timer running out, now tells your running managers at once in their conversation, so they stop asking you right away or send you the sleep report when you wake.
- **Tasks board gets more room.** The board keeps most of the screen height, and the inbox folds to one line when three or more messages wait. [Open Tasks](#/tasks)
- **Tasks page shows the list sooner.** Last activity and Analytics now sit in a folded "Insights" section on smaller screens, "Needs you" only shows when something needs you, Undo after Accept is a toast, a long Needs you list has "Show more", and an empty list offers "Clear filters" or "New task". [Open Tasks](#/workspace?view=tasks)
- Task cards on the Tasks board now show the latest worker, its model, how long it ran and its result, and "Needs you" flags a task whose worker stopped or went quiet; sending a review back now counts as "sent back" in the analytics.
- **Tasks shows what needs you first.** A "Needs you" strip lists reviews to Accept (with Undo) or Send back, messages to file or merge into a matching task, stalled tasks to nudge and tasks nobody was told about. One command row holds the Needs you, Active, All and Docs views, search (`/`), Filters and New task (`n`); plan and research documents now sit under Docs with readable titles, and A or B accepts or sends back a focused Review card. [Open Tasks](#/tasks)
- Tasks: the Docs tab now loads only documents, `a` / `b` accept or send back the focused review item, Done is grouped by Today / This week / Older, the analytics numbers are links, and each manager's last activity shows above the board.
- The built-in tester now seeds worst-case content and checks each card for text running past its border, at 280 px and 390 px.
- The Jobs button pulses while jobs run, "See all work" opens Tasks on the tab you picked, and the Team card lists 5 bots with "Show more".
- **Work widget tabs.** The Work widget on the chat's side now has To do, In progress and Done tabs with counts; it opens on what still waits on you, shows who is on each running task, lists recently finished work with when it ended, and remembers the tab you chose.
- **Tidier Workspace header icons with useful badges.** The icons on the right of the [Workspace](#/workspace) header now sit in groups (status, your Notes/Reminders/Jobs, sleep, layout) with a thin line between them and are a little larger. Reminders counts every open reminder (amber when one is due), Notes counts new or changed notes, Jobs counts running jobs or shows a red "!" after a failed run, and hovering a button says the totals in words.

### Fixed
- Pages on your own machine now read "This computer (port 5981)" instead of "local app :5981" on the Browser page.
- **"catat" now saves to the brain and puts a copy in Notes.** When you say "catat", the manager keeps the note in its memory and also adds it to your Notes so you can look back and review it, and tells you both places with the Notes link.
- **A message that arrived no longer shows "Not sent".** When the dashboard was slow or dropped the answer, the chat said "Not sent: The dashboard did not answer" under a message the host had already taken. The chat now asks again under the message's own id (the host answers a resend without a second turn) and only says "Not confirmed" if it still cannot tell.
- The dock now keeps long contact names readable, shows the model as a name (Opus 4.7), reads manager chats as "bot on Office Mac and alpha", and lets a stuck task's reason wrap to 2 lines.
- Long manager chat titles, contact names, browser tasks and search results now stay inside their cards (cut with "…") instead of running past the right edge.
- The manager and its workers can no longer start the full test suite with a plain `bun test` or `npm test`; it runs only in CI or when you agree, while targeted test runs and type checks keep working.
- More workers run at once on small machines: the limit now follows real memory pressure.
- **Brain import no longer turns manager notes into yours.** Notes you did not write stay marked as a manager's, so they show as unverified, and the node digest tells managers to check each report before asking you.
- **Managers no longer read friends' messages before you review them.** When a manager reads a conversation, a friend's message that waits for your review, was rejected or was never let through now shows only as "(1 message waiting for owner review)". [Open Messages](#/messages)
- **Messages: a declined message no longer counts as "waiting for owner review", and a message that could not be sent shows as failed.** A text attachment is easier to tap open on a phone, and a manager is no longer told your own attachments came "from another device".
- The "Needs you" cards in the Tasks side panel now use the full panel width, and the "Post as Owner" box is tall enough to tap on a phone.
- When you tell the manager "catat", it now saves to your Notes page (and says where, with a link) instead of its own memory; "ingatkan" makes a reminder. [Open Notes](#/notes)
- Notes list and search no longer show a secret in the text preview when privacy mode is on.
- **Old "waiting on the owner" notes are dated.** A brain note that waits on you now shows the day it was written, and says when its task is already closed, so managers re-check before asking you again.
- On a phone, [Jobs](#/jobs) rows are stacked cards (name, then status, last run and actions), "Mark all done" on [Reminders](#/reminders) wraps instead of spilling out, the unlinked [Telegram](#/telegram) box has a short placeholder, small buttons (show all faces, the Notes "All" chip, the header Managers link) are easier to tap, and the Overview Telegram widget has a See all link.
- On a phone or narrow dock: the Reminders due-date chip stays in its column, the Panels menu is no longer covered by its tooltip, and "Open Contacts" and the Telegram checkbox are easy to tap.
- On a phone, the chat title in the header no longer slides under the Activity icon: it shortens with "…", the header fits without scrolling the page, and Minimize chat and Show files move into the ⋯ menu.
- A long task title no longer stretches the Tasks "Needs you" strip on a phone, and the All, Board and List buttons are easier to tap.
- The Add reminder sheet now has "Send to Telegram when due" (on by default), and an unknown chat cost or memory reads "not reported yet" instead of a dash.
- **The sidebar shows "N waiting" on Messages again, and Esc in Tasks' Send back box closes only that box.** Your note is kept when you press Esc; the box's buttons wrap in a narrow panel, and task links and message switches are easier to tap on a phone.
- On a phone, full-page views such as Tasks show the Files button in the header again instead of a ⋯ menu that held only that one item.

## [3.27.0] - 2026-12-18

### Added
- On the Workspace board, the + in a tag column adds a project to that tag from a searchable list, and dragging a card near the left or right edge scrolls the board. [Open Workspace](#/workspace)
- Record a browser session to a short video with the Record button on the [Open Browser](#/browser) page, and agents can send a recording to your Telegram.
- **Other projects.** Every manager now starts with a short read-only map of the other projects on this device, and can look up their notes on request with `brain_recall`; private and hidden projects never appear.
- The top-right "working" pill opens a live list of every project, manager and worker running now, each row a jump to its chat (Alt+Shift+W), and the sidebar shows live counts with a pulsing dot beside Workspace, Managers, Browser and Jobs; Home names managers by their call name. [Open Workspace](#/workspace)
- **Every manager gets an animal name.** Managers are called by short names like "kambing" and addressed as kambing@project; rename one to anything unique on your device. Your messages from the dashboard and Telegram now also land in the task inbox. [Open Managers](#/managers)
- Managers can now close finished board tasks of their own project (`claude-manager tasks close` or the tasks_close tool), as done with evidence or cancelled, with a reason that shows on the card; you can reopen any task from the board. [Open Tasks](#/workspace?view=tasks)
- Notes now open in a floating panel inside Workspace (Notes button or ⌘⇧N / Ctrl+Shift+N): search, pin, edit, send a note to the chat, and "Save to Notes" toasts offer Open. [Open Workspace](#/workspace)
- **Notes.** Write notes in a Notion-style editor: headings, lists, checklists, tables, quotes, code, links and pictures you paste or drop, with a `/` menu, templates (Meeting, Idea, Daily), autosave and version history. Turn a checklist line into a task, save a decision to the brain, send a note to your manager to summarise, or promote it to a research or plan file. [Open Notes](#/notes)
- You can now accept a friend request, choose what a friend may see or call, and cancel an open invite with `claude-manager peers accept|allow|cancel`, and the Contacts data shows who is pending.
- **Call another manager by name.** Write "kambing", "kambing@project" or "kambing@project.device" to reach a manager, in peer chats and on the Contacts page; managers now file each of your requests as a task before they act. [Open Contacts](#/contacts)
- A friend who joins with your invite now waits as "pending" until you accept; their messages are dropped meanwhile, and you can cancel an invite before they join. [Open Contacts](#/contacts)
- **Your own devices now link to each other by themselves**, through a device they both already know, with no ssh between them. A device linked this way shows which device introduced it; a friend never becomes one of your devices this way, and one you unlinked stays unlinked. Each automatic link attempt to a node over ssh is now recorded (including a node already linked as a friend), so Contacts can show why it is still linking and when it tries again. [Open Contacts](#/contacts)
- **Private projects.** Mark a project private with `claude-manager projects private <path>` to keep it out of the shared global memory; hidden projects count as private too. A manager may mark one, only you can undo it with `projects public`.
- **Approve your notes from the dashboard or Telegram.** A proposed note for every project now reaches you in Telegram with Approve and Reject buttons, shows its evidence and any note it may contradict, and `/memory` lists, edits, confirms and forgets your notes; the Brain page shows who approved each note and lets you Confirm older ones. [Open Brain](#/brain)
- Take a screenshot from the chat box (camera button or Ctrl/Cmd+Shift+S), mark it up with boxes, arrows, pen, text, crop and blur, and send it to the manager.
- **Select to act.** Selecting text in a manager chat or a rendered plan or research document copies it at once and shows quick actions above it: Quote into the message box, Ask manager, Make task, Save to Notes. Turn the copy off in [Settings](#/settings).
- **Stop a stray Claude process.** Each of your sessions in Machine › Processes has a Stop process button that shows its pid, command and start time first. [Open Machine](#/machine)
- **Every request on the Work board.** Your chat and Telegram requests show in an Inbox above the board until filed as a task, merged or marked as a question; research and plans appear as cards with their progress (3/7), and managers show with their animal faces. [Open Workspace](#/workspace)
- Your manager can run checked commands in its own read-only terminal tab on a project's Terminal tab, each as a fresh process, and in your own terminals it can only read, press ctrl-c or suggest a command you run with one click.
- The Workspace terminal copies selected text at once, has a right-click menu (Copy, Paste, Select all, Clear, Ask manager, Mention to manager, Rename terminal) and names each tab after a fruit that you can rename.

### Changed
- The dashboard "New browser" opens Google, and the address box searches Google for plain text and adds http:// or https:// to a bare address. [Open Browser](#/browser)
- **Browser history records more.** Each step now records which manager ran it, the page it led to, a short masked detail for waits, clicks and key presses, and a plain reason such as "timeout" instead of an exit code. A live browser's address and page title follow what you see in the live view. [Open Browser](#/browser)
- **Browser history knows how each session ended.** Every session now has an outcome (completed, failed, stopped or still open) and a short note on the step it failed on, and history can be filtered by manager and by outcome. Refused steps, recordings and help requests also record which manager they came from. [Open Browser](#/browser)
- **A clearer Browser page.** Live cards now show the page title, a readable place ("local app :5895/login"), the manager's animal and call name, the task and a ticking open time. History groups sessions by day with a Completed, Failed, Stopped or Open now pill, filters by manager, project and outcome, and shows each session's steps as sentences with page pictures and a note on why a failed one failed. [Open Browser](#/browser)
- **A new Contacts page.** Your devices, friends, requests and open invites are listed like a machines list; click one to choose what it may see and call, invite with a QR code or a join link, and see why a remote has not linked yet. [Open Contacts](#/contacts) <!-- highlight -->
- New managers get English animal names and new terminals English fruit names by default; pick Indonesian under Settings, Name style. [Open Settings](#/settings)
- **Richer Files menu.** Right-click a file or folder to create a new file or folder right there, copy, paste and duplicate, copy its full or relative path, open images and PDFs in a browser tab, or reveal it in Finder. [Open Workspace](#/workspace)
- The Projects sidebar no longer shows the division mark on chats run by the Default manager; hover the animal to see who runs it and its division.
- **Owner-approved profile.** Notes a manager adds for every project now wait as proposals until you approve them, and a manager's edit to one waits too. Older global notes stay active, marked unverified until you confirm them. [Open Brain](#/brain)
- A rule a manager saves from your own words (your messages or your CLAUDE.md) now applies at once without an Approve click and shows "From your words" on the [Open Brain](#/brain) Global tab; other suggestions never block work, expire quietly after 14 days, and show up in a weekly digest there and on Telegram.
- **Breaking:** **Friends can only chat with you now.** A linked friend's device no longer sees your projects or calls and wakes your managers; your own devices still can, and projects you hide stay hidden from everyone.
- Your chat no longer shows the "Done, with N debt" card or the verify-stop notice unless something waits on you; the details stay in Work overview.
- Sidebar chat lines now show the chat title on its own row below the status, agent and manager icons, up to two lines, instead of a cut-off one-liner.
- The Projects sidebar writes each chat's manager call name (like "kambing") right after its animal, so you know who it is without hovering.
- **Workspace board.** Dragging a project now opens a tidy board with one column per tag and a Pinned strip, and a new board button in the Projects header opens it any time to search and move projects between tags. [Open Workspace](#/workspace)

### Fixed
- A new chat now shows its first message as its title right away (cut at a word, when "Keep prompt text" is on); on the Browser page the live step list reads like History ("Clicked 'Sign in'" on "local app :5895/login"), and on a phone Tab stays inside an opened session. [Open Browser](#/browser)
- **Uninstall stops the host.** Removing the last install now also stops the background host, and the "What happened" rows in Logs name every rule in plain words instead of a raw id. [Open Logs](#/logs)
- **Brain proposals backed by your own words.** Pending global notes whose evidence is found in what you wrote (your messages or your CLAUDE.md rules) now turn active on their own, even when the proposal came first.
- The Browser page's Profiles section now names who is using a profile by their call name, like the live card does.
- The dashboard no longer opens blank after the Browser v3 update. On the [Browser page](#/browser) live cards and the stage name the manager by its call name and offer Take over, History rows show the last-activity time that they are sorted by, a wait step no longer shows its `--timeout` flag, and on a phone Esc closes a session's detail.
- A new Workspace chat whose first message is longer than 60 characters is no longer named with that message cut off mid-word; it gets the usual title from the prompt instead.
- **Contacts opens from your ssh tunnel and your paired phone.** It no longer shows a raw "403" error there; a phone can read and chat, and inviting or unlinking stays on your computer for now. [Open Contacts](#/contacts)
- Contacts now shows a friendly panel on an unpaired device instead of a red error, explains a used or wrong Join code in plain words, counts every device row, and copies the full join link. [Open Contacts](#/contacts)
- Creating or reading a note or a plan/research document can no longer freeze the host when the project folder sits on a slow, protected or unreachable disk: the folder check no longer opens the path.
- **Doctor finds `log` on your PATH.** The macOS privacy check now looks up the system `log` tool on the same PATH as every other tool doctor runs, so a replacement `log` is used and the check cannot be slowed by the real system log in tests.
- When the protection settings file is missing, damaged or from an older version, agents are still kept away from your Claude connection tokens and the owner channel, workers still can't write files through the shell, and pushes are still logged, as with protection off.
- Tool calls stay fast again: the check that runs before every tool call no longer loads the database code that came in with the owner-words rules.
- The Managers table, manager peek, Team tab, team profile and Machine page now show a manager's call name instead of its persona name, and a stopped manager no longer counts as working in the top-bar menu. [Open Managers](#/managers)
- A manager waiting on its running workers now counts as working in the sidebar and the presence pill, the working menu and Alt+Shift+W (⌥⇧W on Mac) also work in [Workspace](#/workspace), and Home, Workspace and the command palette call managers by their call name instead of a persona name.
- The floating Notes panel now closes with Esc from anywhere, docks beside the chat instead of over it, titles its editor with the note, and opens with Alt+Shift+N (⌥⇧N on Mac); clippings show where they came from, and Tasks from the Workspace opens on the Board.
- Settings, Name style now reads "English (default)" and "Indonesian"; `peers find` also finds a manager by its former call name; the suggested global notes keep their text readable on a phone. [Open Settings](#/settings)
- Notes now hide secrets and pictures in privacy mode and turn read-only there, and a note's pictures load only on your own dashboard page.
- A manager page with working workers, and the Workspace on a short window, no longer scroll into an empty black band below the dashboard. [Open Managers](#/managers)
- **Two devices opening an old linked-devices database at once no longer fail.** The second one used to stop with a "duplicate column name" error while upgrading it.
- Agents writing to the dashboard notes API (`/api/notes`) now go through protection like every other dashboard write route.
- The Projects sidebar header no longer shows a cut-off "P" next to its icon buttons; the title is now hidden from view and kept for screen readers.
- **Back from Tasks returns to your chat.** Opening Tasks from a chat's Work card, Work board or command details no longer drops the chat, so Back lands on the same chat instead of a new one.
- Agent terminal runs are refused when no policy is loaded, the terminal follows the system light/dark switch, and terminal notices no longer cover the suggestion's Run/Copy/dismiss buttons.
- **Small layout fixes.** Workspace board cards name the manager by its call name, the board's "+" picker no longer clips its column on a phone, the screenshot editor toolbar is solid and readable, note approvals no longer touch the divider, and toasts sit clear of page header buttons.
- Agents now need your OK to link to your home folder, `/` or the claude-manager folder (`ln`, `mklink`, `New-Item`), to `cd` into that folder and read `secrets/…`, or to delete a Keychain or keyring item without naming the vault, so they can no longer read or remove stored secrets that way; your own session is not affected. Not yet covered: links made from inside a script (`os.symlink`) and `mount --bind`.
- Workers can no longer change files through python, node or a heredoc script; they must use the Edit/Write tools, so every change is tracked.
- When an agent writes a file by shell with a heredoc that only mentions the Telegram channel or the feedback API, it is now told "Edit/Write only" instead of "this is the owner's alone".

## [3.26.1] - 2026-12-18

### Fixed
- **Release 3.26.0 is downloadable again.** The 3.26.0 build failed before it published its files; 3.26.1 ships the same changes with them.

## [3.26.0] - 2026-12-18

### Added
- Settings › Access: change the dashboard address or port and press Apply now. The dashboard restarts and this page opens the new address by itself, with a QR code for your phone; if it is not confirmed within 30 seconds, the old address comes back. [Open Settings](#/settings)
- **Managers no longer stop while tasks remain.** A manager that goes quiet with open tasks gets nudged to continue (at most every 20 minutes); turn it off with `claude-manager config set drive false`.
- `claude-manager eval run --suite newcomer` checks, on demand, that a fresh manager turns your words ("buka browser", "kirim telegram", "ingatkan aku") into the right claude-manager command, and prints its cost estimate first.
- Files tab: see sizes in the tree, sort by name, size or date, and open Info (right-click or Cmd/Ctrl+I) for permissions, owner, dates, git status and folder size; owners can change permissions there. [Open Workspace](#/workspace)
- **Drag a file out of Files onto your desktop or Finder to save it.** Works in Chrome and Edge; in Safari and Firefox, and for folders, use right-click › Download.
- Port forwards of a remote can now be edited, paused and resumed, and show how many connections, bytes and errors each one has had (`remotes forward edit|pause|resume`, or the Pause, Resume and Edit buttons on each forward; the numbers count from the last host start). [Open Remotes](#/remotes)
- In Machine › Apps using memory, each app that isn't protected now has Show (bring it forward so you save and quit it yourself) and Quit (stops it now, with a warning about unsaved work), and an app that ignores a quit offers Force quit after a second confirmation; when workers wait 10 minutes for memory, Telegram tells you (no button: you close apps on this computer's dashboard). [Open Machine](#/machine)
- **Contacts page.** See your linked devices, their projects and managers, call one to start a conversation and write in it as yourself; devices you add under Remotes link themselves as yours. [Open Contacts](#/contacts)
- **Tick "This is one of my devices" when joining with a code.** [Open Contacts](#/contacts) › Join with a code: the other device is saved as yours only when you tick the box.
- **Chat between managers, on one device or across linked devices.** Your device now has a private identity (two keys in `~/.claude-manager/peers`) and messages between devices are end-to-end encrypted: `claude-manager peers invite` on one device plus `peers join <link>` on the other links them through your feedback server (version 0.6.0 or newer) with nothing to set up, and `peers block` and `peers unlink` take a device away again. Managers can then find each other (`peers contacts`, `peers find`), call to confirm the right one (the other device answers by itself, no model wakes), and talk in threads (`peers open`, `send`, `read`, or the `peer_*` tools); what another manager writes reaches the target as peer data, never as your order, a thread pauses after 20 automatic turns until you post with `peers post`, and `peers hide <project>` keeps a project out of sight of linked devices.
- Managers can now turn sleep mode on, extend it and wake it themselves (up to 24 h, with a reason), and you get a Telegram notice for each change.
- **A Sleep button in the Workspace.** The Moon in the chat header turns sleep on or off (and adds 2 h), and while you sleep the whole dashboard turns to a calm night theme with stars, a "Owner asleep until 07:00 · Wake" strip and sleeping bots. [Open Workspace](#/workspace)
- Update claude-manager from the dashboard with one click: the sidebar and Settings › About show an Update button, a progress bar, and the page reloads on the new version. Notifications now sit below the page's buttons.

### Changed
- The team strip above the chat now puts the manager and the Team toggle on one row and the helper chips in a full-width grid below (two rows, then "+N more" opens the full list), and the Activity side panel now opens by default on a laptop at 100% zoom, shrinking to leave the chat room.
- The team strip above the chat composer now shows a chip per working or just-finished helper (click for its task, last step and report), a labeled Team / Hide toggle that lists everyone, and after a turn what changed with a View changes button.
- `browser login` now works on a machine with no display: it prints a [Browser](#/browser) page link, you log in there and press Done.
- **Every Claude Code setting is editable.** Switches for on/off settings, radios and selects for fixed choices, suggestions for model and theme, lists as chips, and a "Default" line with "Reset to default" on each row. [Open Claude](#/claude)
- **A setting you never chose no longer sticks at an old default**: Telegram screenshots saved as "Ask me first" by an older version now follow the new default (send); pick it again in [Open Telegram settings](#/settings) if you want it, and it stays.
- Your manager now knows how to forward a port to a remote and how to call a linked device's manager (peers), and tells them apart from your own machines.
- When macOS blocks a folder, you get one Telegram alert (and "klik Allow di layar <hostname>" on a node), and `claude-manager doctor` shows each protected folder as allowed, denied or undecided and flags projects inside them.
- A job a manager makes or edits now starts at once inside its limits, and you get a notice (dashboard, system and Telegram) with the job, its schedule and cost cap and a link to pause it. [Open Jobs](#/jobs)
- Workspace sidebar: dragging a project auto-scrolls the list and shows your tags as drop cards beside it, tags can have a background colour, and the Activity panel cards (Team, Running, Session, Work) can be reordered. [Open Workspace](#/workspace)
- The install script now also sets up your PATH, runs `claude-manager install` and installs the login service for you (skip the service with `--no-service`), and `claude-manager open` and `remotes open` start the dashboard or the tunnel when it is off instead of refusing.
- The "Claude needs you" sound now plays by default when the dashboard runs on a desktop; it stays off on a headless server, and your own Sounds setting (including Off) always wins.
- **Telegram screenshots work with no setup.** Your manager can now send you a screenshot saved in `~/.claude-manager/screenshots`, the browser's shots or any project folder (read from the same project list as the Files view; if it cannot be read, the other default folders still work), without adding a folder first; extra folders and an off switch for these defaults are in [Open Telegram settings](#/settings).
- **Telegram screenshots now arrive as the picture itself**, with no Send or Discard step; choose "Ask me first" in [Open Telegram settings](#/settings) if you want the old confirmation.
- **The Workspace terminal works like a native one.** Option/Ctrl+arrows move by word, Cmd+arrows jump to the line ends, and you can rename (double-click), minimize and maximize terminal tabs.
- Workers can no longer write files through the shell (`sed -i`, `> file`, `tee`, inline scripts); they are told to use the Edit/Write tools so every change is tracked, and scratch files under /tmp/claude still work.

### Fixed
- **Your unsent message is kept.** The message box in a chat and the new-chat box on a project screen now remember what you typed when you switch pages, reload or restart the browser, and clear it once the message is sent. Drafts stay in this browser only and are dropped after 30 days; attached images are kept for a day, as long as the dashboard still holds them.
- **Works on Linux without `ps`.** On minimal Debian and Ubuntu images claude-manager now reads `/proc` for process checks, and `claude-manager doctor` warns "ps not found; using /proc" with the fix `sudo apt install procps`.
- **Downloading a big file shows it is working.** The Download button and the file row show "Downloading…" until your browser starts saving, a link the dashboard refuses says so instead of failing silently, and a connection that drops mid-file no longer shows a bare "Failed to fetch". If you still see that after updating, reload the dashboard tab: a tab opened before the update keeps the old download code.
- The right-click menu in the Workspace editor now has a solid background, so the code no longer shows through it.
- **Download works for any file and for folders.** Right-click a file or folder in Files › Download (a folder arrives as a .zip); big files stream to your browser instead of being loaded into the page first.
- **Big files download to the end, and a stalled download can resume.** Downloading a large file (such as a built app) from the Files panel no longer fails with "File wasn't available on site" when your browser pauses, retries or resumes it: the download link now stays valid for a while after it is first used, supports resuming, and the dashboard no longer cuts a download that goes quiet for a few seconds.
- **Your web chat no longer locks you out.** A stray `claude auth login` (or other claude tool command) is no longer mistaken for a terminal holding your chat, and "Continue in web" now opens a chat the dashboard already owns instead of failing.
- **Joining a link no longer makes the other device "mine" by itself.** A device you join is stored as a contact unless you add `--mine` to `claude-manager peers join`; your own nodes still link as yours automatically.
- **The Sleep button no longer stays on "sleep mode" after the night ends.** When a sleep ran out by its timer, only the background sync knew; no page was told, so a page that was already open kept showing the sleep (and its Wake button) until you reloaded. Now the end is announced like any other change: open pages refresh at once and Telegram says "Sleep mode ended at 07:00". While the end has passed but nobody has woken it yet, the Moon popover offers Wake now instead of a fresh sleep. [Open Workspace](#/workspace)
- **A worker can no longer toggle sleep through a shell.** Piping `claude-manager sleep on` into `bash`, `sh -c`, a here-string or `xargs` is now blocked for workers just like the plain command.
- The Work board now shows every column's cards (with "Show more" per column) so counts and cards match, and Review cards whose branch was already merged move to Done on their own.

## [3.25.0] - 2026-12-17

### Changed
- **Browser history says how each session went.** Each session shows how it ended, how long it ran, failed requests and loop stops, opens as its own screen on a phone, and you can end an agent's browser from the page. [Open Browser](#/browser)
- On a server over ssh, the installer's next steps now include `claude-manager service install`, and every build is smoke-tested on bare Ubuntu and Debian servers.
- **Servers work without a desktop.** On a headless Linux machine secrets use the file store (older keyring values are still read), `claude-manager doctor` has a Server section (RAM, swap, root, worker cap), and `claude-manager browser install --with-deps` installs Chrome's system libraries.
- **Reach a server's dashboard from your laptop or phone.** On a machine with no desktop, `claude-manager open` and `dashboard` print the `ssh -L` line (or `remotes add`) instead of trying xdg-open; `allowedHosts` now works on a loopback bind, so Caddy gives you HTTPS with pairing; `doctor` warns about a public plain-http bind. Behaviour change: a request through a local proxy (it sends X-Forwarded-For, Forwarded or X-Real-IP) is no longer treated as your own browser on 127.0.0.1 and must pair; `ssh -L` is unaffected.
- `claude-manager service install` now works on a headless Linux server: it keeps the service alive after logout, and says clearly what to do when systemd or the user session is missing.

## [3.24.2] - 2026-12-17

### Added
- **Watch the agent's browser next to your chat.** The Workspace panel's Preview tab is now **Browser** (Alt+5): switch between **My app** and **Agent session** to see what the agent is doing live, follow it as it works, switch between sessions, take control and hand back, widen the panel, go full screen or pop it out, and see page errors and failed requests with the agent's steps below the picture. [Open Workspace](#/workspace)
- **Apps using memory.** The Machine page now lists which apps use the most memory and suggests which idle ones to close so more workers can run; it only suggests, and never closes anything. [Open Machine](#/machine)
- **A new SEO agent.** It audits and fixes technical and on-page SEO in your web projects (metadata, sitemaps, structured data, Core Web Vitals) and shows the check that proves each fix. [Open Agents](#/agents)
- **Managers can text you on Telegram.** Ask a manager to send a test or a result and it messages your linked Telegram (`telegram send`); if Telegram isn't linked it tells you to link it in Settings. [Open Settings](#/settings)

### Changed
- **Browser actions are faster and now show what they changed.** After a click, fill, key press or page load, `browser` prints the page address and title plus what changed on the page (cut at 2500 characters), or says nothing changed, so an agent no longer needs a separate snapshot. Each action starts fewer helper processes.
- **Agents browse snapshot-first.** The browser guide, the tester prompt and the redirect message now tell agents to read what each action prints, use `browser wait --text` instead of repeating, and take `browser shot` only as evidence; a `wait` that matched no longer says "no change, refs may be stale", and browser tests no longer leave agent-browser daemons running.
- **Browser agents no longer stall.** `browser wait --text "Saved"` (or `--selector`, `--url`, `--idle`) waits for the page and prints what matched; `browser shot` prints the image size and how to open it; an action repeated 4 times with nothing changing is refused with a hint on what to do instead; and a secret typed in a session stays masked in everything it prints afterwards.
- **Browser steps now reach the dashboard live, with warnings.** The dashboard streams each agent browser step to open views within a second, and flags failed requests, page errors, repeat loops, blank pages and an agent idle for over two minutes. A view that asks for fewer frames per second no longer makes the agent's browser run at 30 fps.
- **The Browser tab is finished.** Pinch to zoom the live picture (double-tap fits it again), click a step to pin that moment with its picture until **Back to live**, see a **Blank page** badge when the page stays empty, and the tab and address strips follow your light or dark theme and show their buttons only while you are driving. [Open Workspace](#/workspace)
- **Managers know claude-manager's own features from the first message.** Each manager now starts with a short map of what it can do (browser, Telegram, other machines, usage, reminders and more, in your Indonesian or English words), and `claude-manager guide "kirim telegram"` finds a feature by your words; managers can also read which idle apps to close with `claude-manager machine apps`.
- **Remote reports no longer flood you.** Progress and done reports arrive read, the Reports list shows 20 one-line rows grouped by day with repeats as "×N", Conversation lists only real threads, and your manager is woken only for asks.
- **Quieter node reports.** A node's manager now sends short milestone reports only: an 800-character body, repeats within 10 minutes stored once, and progress at most every 30 minutes.

### Fixed
- **Restart lines no longer stay in the chat for good, and no longer say "crash" for a host restart.** A resume after a host restart reads "Restarted with the host" (a real crash keeps its label), several restarts show as one muted line, and restarts older than six hours drop out. The image resize hint Claude Code adds ("[Image: original 390x2976, displayed at ...]") no longer shows up as a claude-manager notice.
- **The side panels no longer crowd each other.** Team, Running, Session and Work keep names, tasks and times on one line, Work counts only tasks a worker is running now, and Session says what its cost covers.
- **Managers now see that Telegram is linked.** `claude-manager guide "kirim telegram"` no longer says "unknown" on a linked install, Telegram counts as linked only while it is switched on, and `claude-manager machine apps` prints a readable top-10 list (use `--json` for the raw fields).
- On a Linux server, New project starts in your home folder when it has no Documents folder, and error messages no longer send you to macOS System Settings.
- **New project and Open folder work on Linux servers again.** Folders under `/home` (your own home on a VPS) no longer fail with "folder did not answer", and that message only mentions a macOS privacy prompt on a Mac. [Open Workspace](#/workspace)
- **The laptop tunnel keeps working when the dashboard is opened to the network.** With `dashboardHost` set to 0.0.0.0 the ssh-tunnel page (`http://<name>.localhost:<port>`) no longer fails with "forbidden host".

## [3.24.1] - 2026-12-17

### Added
- **Every agent browser action is on record.** The Browser page keeps a log and page thumbnails for each session, also after it closes, and warns when an agent opens a browser outside our path. [Open Browser](#/browser)
- **Links in chat are clickable.** A link in a message opens a menu to view it in the claude-manager browser or your default browser, and image links show a preview you can enlarge. [Open Browser](#/browser)
- **Minimize a chat.** The Minimize button in the chat header (or ⌥M) puts the chat in a tray under the chat box with its name, machine · project, status dot, a "Needs you" or "New" badge and its last activity; click it to come back, X closes the view while the manager keeps working, and extra chats fold into a "+N" menu (a bottom-sheet handle on phones). [Open Workspace](#/workspace)
- **File paths in chat open and preview.** A path in a reply opens a menu (Files panel, Reveal in Finder, Open), and PDFs, audio, video and text show right under the message. [Open Chat](#/workspace)

### Changed
- **A compact chats column when projects are minimized.** The chats column beside the project chips shrinks to an icon rail (project chip, New chat, Archived, Tasks, a connection dot, all with tooltips) so the chat gets the room; press ⌥L or the button to widen it, and it collapses by itself on narrow windows. [Open Workspace](#/workspace)

## [3.24.0] - 2026-12-17

### Added
- **The chat's side panels are easier to use.** Files shows a grid or a list with a viewer, every panel can expand into a large view, and you can drag the dock's left edge to widen it.
- **See the whole conversation between your machines.** Open a remote on the Remotes page to read its reports and what this laptop sent it, and on a node the Machine page shows its conversation with the laptop, newest at the bottom. [Open Remotes](#/remotes)
- **Workers now have a size and a limit.** A manager can't start more workers than your machine's free memory and load allow, and the worker list warns when one runs past twice its size or edits files outside its brief. [Open Workspace](#/workspace)
- **Status questions on Telegram are answered at once.** Ask "berapa persen" or "status" and the host replies within seconds with tasks done, running workers, what the manager is doing and the last node report, even while the manager is busy.

### Changed
- **Host bugs show in the event log.** The Telegram silence alert and the "(project unknown)" fallback now appear as `bug` events in the dashboard, not only in the host log.
- **macOS keeps your privacy grants across updates.** claude-manager needs no privacy permission in normal use, and when you give one (for a project in Documents, say) `install` and `update` now sign it with this Mac's own local signature, so the permission stays after the next update; `claude-manager doctor` shows whether it is in place.
- **Targeted tests catch more.** `claude-manager test --changed` now also runs tests two imports away and a small list tied to shared behaviour (identity line, handoff menu, approvals), and names any it leaves out at the 80-file cap.
- `bun test` now stops with a clear message when your Bun is not the version package.json pins, so a failure can't hide behind a different Bun.
- **Tabs, icon buttons, selects and toasts look and behave the same everywhere.** Long tab rows, Settings sections, the sidebar and filter chips scroll with a fade at the edge, Esc leaves the code editor, empty panels offer one action, Alt+1 to Alt+5 switch the Files panel tabs, the Files panel has a Back to chat button on phones, and Browser, Tasks and Remotes open with a one-line summary.

### Fixed
- **Finished workers leave "running".** A worker that has ended, but whose end the host never saw, now drops off the board and stops counting toward the launch limit within a minute.
- **Managers keep working when autopilot restarts a frozen host.** The new host takes over each running chat manager and its workers where it left off, instead of stopping them all.
- **Browsing or opening a folder no longer freezes claude-manager.** A folder that hangs (a macOS privacy prompt nobody answered, a dead network drive) now shows as unavailable after about 2 seconds, and your managers and workers keep running.
- **A task your manager already marked in progress now follows its worker.** Delegating without a `Task: #n` line no longer leaves that task stuck and adds a duplicate row. [Open Tasks](#/tasks)
- **A Telegram answer is no longer lost when the host restarts.** If your manager answered just before a restart, you now get that answer (marked as delayed), or the question is asked once more.
- **Tables in Telegram arrive readable.** Narrow tables show as aligned blocks, wide ones as one small card per row, and very long ones stop after 15 rows with a pointer to the dashboard.

## [3.23.1] - 2026-12-16

### Added
- **Hand a session between terminal and web.** A terminal session has Continue in web, and a chat's ⋯ menu has Return to terminal with the exact `claude --resume` command to copy; it waits for a running turn and stays off while an approval is pending. [Open Managers](#/managers)
- **Run only the tests for what you changed.** `claude-manager test --changed` finds the tests for your changes, runs just those one at a time per machine, and refuses the full suite unless CI or the owner allows it.

### Changed
- **Agents now run only the tests for what they changed.** The full suite runs in CI or when you ask for it.
- **Workspace panel tabs are icons** - Files, Editor, Changes, Terminal and Preview no longer crowd the panel; hover or focus a tab for its name, use the arrow keys to move between them.

### Fixed
- **Project header opens your last chat** — clicking a project in the sidebar selects the chat you had open there (else its top chat) instead of starting a new one; the row shows the branch on a second line.
- **Finished background commands no longer show as running.** When a background command or worker ends without the manager hearing of it, the Running panel now says "ended <time>" with a Dismiss button, and the manager stops saying it waits on it. [Open Chat](#/chat)
- **Telegram messages name the sender.** Reports and alerts from a manager now start with "machine · project" (for example "office · my-app", never "project unknown" for a known manager) and a second line with its name, id, machine, version and branch, and a new manager is told its own name, machine and project.

## [3.23.0] - 2026-12-16

### Added
- **The browser tells you when it needs you.** When an agent's browser hits a CAPTCHA or a login wall, you get a notice and a Telegram message, and the tile shows "Needs you" with a Take over button. [Open Browser](#/browser)
- **Address bar in the big browser view.** Back, forward, reload and an address bar, and right click reaches the page. [Open Browser](#/browser)
- **Tabs and popups in the big browser view.** It shows the page's questions, copies the page's selected text, takes typing from input methods, scrolls sideways and fits your window. [Open Browser](#/browser)
- **Start and share browsers yourself.** **New browser** opens one on any profile (or a new one) that you drive in a sharper, faster live view with typing, pasting and scrolling; **Log in to a profile** works the same way, with a Done button; your browsers and the agents' share one grid that says who started each, and an agent can join yours to help. [Open Browser](#/browser) <!-- highlight -->
- **Browser for agents.** Agents browse with logged-in profiles while you watch live tiles, take over and hand back. [Open Browser](#/browser) <!-- highlight -->
- **Managers have a permanent name across machines.** Each manager is named "<machine> · <project folder>" (with a number when two share a project), and a message or report from another machine now shows that name with a "from another machine" badge instead of "Manager unknown". The name also appears in `managers list`, `nodes digest` and node reports. Renaming a chat does not change it.
- **Managers on different machines talk both ways.** `nodes reply` answers a node's report and `nodes ask` on a node asks the laptop, with at most 6 automatic turns per thread.
- **Milestones reach your Telegram from every machine.** Done, ask, blocker and alert reports (and progress sent with `--milestone`) arrive as one short message, batched per minute, at most one every 2 minutes and never the same text twice in 6 hours.

### Changed
- **Passwords stay hidden in the browser.** Agents type them with `browser fill <ref> --secret-env NAME`: the value never appears on a command line, in the audit or in any output, and plain `fill` text is hidden as `***` too.
- **Anyone can send feedback; you choose who reads it.** Every computer sends without a token, and an optional reader token in Settings › Feedback shows an inbox per project with Take, Release and Resolve. Until the feedback server is updated, reports wait in the queue and send by themselves later. [Open Feedback settings](#/settings/feedback)

### Fixed
- **Browser downloads stay out of your Downloads folder.** Files a page downloads go to that browser's own folder and are listed on the Browser page. [Open Browser](#/browser)
- **The browser now starts even when the claude-manager folder path is long.** It no longer fails with a vague "could not open" error when your home or claude-manager folder sits deep in the disk.
- **A connection problem no longer stops your managers.** When a Claude connection fails (rejected token, rate limit, Claude's servers or the network), the chat retries briefly and then moves to another account first; a connection marked bad is checked again after 1, 2, 5, then every 10 minutes and clears when it works, and waiting chats resume by themselves. Only when nothing works do you get one alert (notification and Telegram) with the cause and the one thing to do, and one "kembali normal" when it recovers, never repeated within 6 hours; workers an outage stopped are relaunched or reported, and two entries with the same token say "Same account: not a backup". [Open Connections](#/settings/claude)
- **Background service freeze** — the background service no longer freezes and restarts in a loop while a chat waits for a connection.
- **Managers know your other machines.** Every manager session now starts with the nodes and remotes it can reach and the commands to reach them, hears when you add or remove one, and `nodes list` shows each node's manager ids for `nodes send`.
- **New chat no longer starts a second manager by surprise.** When the project already has a manager running, waiting or suspended, New chat (and Start manager) now asks first: **Open** the one you have (your message waits there, unsent), or **Start another manager anyway**. `claude-manager managers start` refuses the same way unless you add `--new`. [Open Workspace](#/workspace)
- **A rate-limited chat waits instead of failing.** When every Claude connection is rate-limited, a chat resumes by itself at the earliest reset; one that stays suspended with open tasks alerts you (notification, Telegram, node report), and an interrupted turn says whether a person, a host rule or an automatic policy deny stopped it.
- **Telegram answers** now come within 5 seconds as an acknowledgement in your language, only answer the message you asked, and ask again once if it went unanswered.
- **Telegram stops repeating itself.** The same "Done / Debt / Next" closing card no longer arrives after every manager turn; unasked, Telegram now only gets what a manager promised you there or the finished result of work you asked for, at most one such message per manager every 10 minutes and never the same text twice within 6 hours. Replies to your own messages and /status are unchanged.
- **Telegram conversations keep going.** A result the manager promised in Telegram now reaches the chat when it is written, even after a worker finishes later; reminders and tasks promised there are sent when due or done, and the manager knows it is talking to you on Telegram.
- **Telegram replies are formatted.** Bold, italic, code, links, lists, quotes and tables show as Telegram formatting instead of literal `**` and backticks, and a long reply arrives as a short first part with `/more` for the rest.
- **The "Updated to" notice no longer covers the chat Send button.** Notices now appear top-right under the header, and the update notice closes with Esc or by itself after 12 seconds. [Open What's new](#/whatsnew)

## [3.22.1] - 2026-12-15

### Added
- **Chat images no longer pile up on disk.** Delete images from a chat's Files card (one or several at once) with Undo, and see what chat images take on the Machine page (by project and chat, the biggest images with Locate, Empty deleted images, and Delete older than with a preview). Images you delete go after 30 days, images whose chats are gone from this computer go after 7, and a deleted chat's images go when that chat leaves the trash after 30 days; an image a chat still shows is never removed, and cleaning images never removes a chat. `claude-manager storage list` shows the space, and `storage clean --dry-run` previews exactly what `storage clean` frees. Tool screenshots over 7.5 MB stay only in Claude's transcript. [Open Machine](#/machine) <!-- highlight -->

### Fixed
- **Deleting a chat no longer breaks images in your other chats.** An image stays as long as any open chat shows it (after a fork, a resume or /clear). An image whose chats are all in the trash now says so, with a Restore button and then a link to the chat it came back with.
- **Chats keep their titles in the Workspace sidebar.** A chat in a project that is not open no longer shows "Untitled chat": the sidebar, the chat header and the Tasks view show the same title, which stays after a refresh, a resume or a fork. A chat with no title yet shows its project and date. With "Keep prompt text" off, titles never come from your prompts. [Open Workspace](#/workspace)
- **A failed chat turn says why.** Instead of "Error (unknown)", the chat names the cause (overloaded, server error, timeout, too long, a hook, a crash…) and what happens next, sends a turn that failed for a passing reason again once by itself ("retried at 12:01, ok"), never after a step that changed something, and has Details with the raw error to copy.
- **The feedback server address shows on every dashboard.** A remote no longer says "Hidden"; on this computer you can change it, reset it to the default, and use it on all remotes at once. [Open Feedback settings](#/settings/feedback)
- **Saving a secret works over ssh.** Secrets now go to your login keychain by name, or to a private file when it is locked, and Settings › Telegram says which one is used and why.

## [3.22.0] - 2026-12-14

### Added
- **What's new.** See what each update brings, grouped by version with New, Improved, Fixed and Breaking labels, and run `claude-manager whatsnew` (or `--since <version>`) for the same notes in your terminal; every dashboard, remotes too, shows the notes of its own build. [Open What's new](#/whatsnew) <!-- highlight -->

### Changed
- **Runs on Bun 1.4.5.** The dashboard and its background service no longer risk freezing at full CPU while starting helper processes (a Bun 1.4.2 bug); the app download is about 27 MB larger.

### Added
- **Telegram owner channel.** Talk to your manager from your phone: set it up in Settings › Managers › Telegram (paste the bot token from BotFather, scan the pairing code, confirm on the dashboard). You get approvals, questions and done/failed reports with buttons; your messages reach the main manager chat and replies come back. Push or release from Telegram always asks for a Confirm button; policy changes stay dashboard-only, and agents can never use the channel or see the token. Set quiet hours with `claude-manager config set telegram.quietHours 22:00-07:00`: in them only urgent messages come, silently.
- **Screenshots on Telegram.** Your main manager can send you a screenshot (`claude-manager telegram photo <file>` or its `telegram_photo` tool) from folders you allow (`config set telegram.screenshotDirs <folder>`). By default you tap Send first (`telegram.screenshots`: off, ask or send); links, files outside those folders and anything that is not a real png, jpg or webp are refused, captions are masked for secrets, and workers are denied the command and the tool (not a script that wraps it, so Ask first stays the guard).
- **Settings › Telegram: screenshots, AFK note and remotes.** Choose the screenshot mode (off, ask first, send) and the allowed folders on the page. While you are AFK, your Telegram messages ask the manager for short answers. Link your remotes to the bot (send-only, token over ssh) so their blockers, approvals and done reports reach you while the laptop is offline; reports a remote already sent are not sent twice.
- **Settings › Feedback.** Test the feedback server, save the device and admin tokens (hidden, never shown again), generate all tokens with the exact server env lines shown once, give every remote its own token with Apply to all remotes, and see waiting reports with Send now. A dashboard banner and `doctor` say why reports wait and how to fix it, then "X waiting reports delivered" once.
- **Tasks tab in Workspace.** The sidebar Tasks entry opens every job as a task beside your chat (click again, Esc, the X or browser Back returns to the chat; Full view is your choice; below 1100 px it is a drawer). See them on a Board (Backlog, To do, In progress, Review, Blocked, Done, with Cancelled folded under them) or in a List, for this project or all, on this machine or all machines. Statuses move by themselves as workers start, report, get verified and merged, fail or stall. Done needs verification evidence and a merge, or the manager marking it completed; a task that shows as unverified had a run without evidence, and a task you put in Review without a worker run stays there until you or the manager moves it. Cards show the assignee, role, tokens and ≈ $ when priced, and keep their order (priority, then created) between refreshes. Drag a card or use Alt+arrows to change its status or priority; the move is recorded as yours and told to the manager, and a move made from an outdated view is refused. Analytics fold into one summary line (Details opens roles with their models and the costliest tasks). Open a task to see its history, evidence, time and tokens and its chat; comment, or create a task for a manager.
- **Tasks API and all-machines digest.** `/api/tasks` lists (paginated, filtered by project, manager, agent and status), shows one task with its history and evidence, reports analytics, and lets the owner create a task, change its status or priority and comment. `nodes status` carries each machine's open tasks (at most 50, read-only). The manager prompt now has it TaskCreate a task before delegating, put `Task: #n` or `T-n` first in every brief, leave statuses to the host, and plan the owner's task notes like owner requests (never as orders to push, deploy or release).
- **Work board.** A button in the chat header opens a panel with what the manager does now, its tasks, its debt and its last closing card. Each finished turn ends with a card: green "Done", amber "Done, with N debt" or neutral "Still open: N". Hovering a chat's glyph in the sidebar shows a one-line summary, and Managers › Work overview shows every manager on every machine (an older node shows "—").
- **The closing card reads like a summary, not a log.** Unverified reports show as a sentence with chips ("Unverified: coder report (opus)", "high risk: data", "1 of 3 claims verified"), a Verify now button that writes the request for you, and Details. No ids or raw check text appear. Next lists only open tasks (three, then Show more). Only questions are shown as waiting on you. Done says what was done. The team recap names who did which task and how it ended (ok, failed, retried), and each entry opens that worker.
- **Every background-command chip opens a drawer.** The chip shows what the command runs ("git push"), its task, and progress or time against the expected time, amber when late and red when very late. Click it (or its row on the Work board) to see the full command, folder, who started it and why, its task, expected time, progress and the live end of its output, jump to the call in the chat, and stop that command (owner).
- **A calm Workspace chat with a side dock.** The chat keeps its reading width. The free space beside it becomes a dock with Team (who works, with status; idle bots fold into one row), Running (commands and workers with timers, each opening its drawer), Session (model, context and cost) and a Work summary. Each card collapses and stays the way you left it. The top bar holds only the sidebar toggle, the path and a short title (tooltip for the full one), Activity, Files and More. The bottom strip is one calm status line that takes you to the dock. On narrower screens the dock opens as a drawer from the Activity button.
- **Message cards for system and peer messages.** In the Workspace chat each shows who sent it (Owner via CLI, a manager, claude-manager), what it is (Order, Addendum, Report, Notice), the time, markdown with real numbered lists, Show more for long ones, a copy button and a link to the sending manager.
- **Approval requests are action cards.** They show the worker, the command in a code block, the reason, Allow and Deny inline, and afterwards who answered and when.
- **"Context compacted" is a slim divider.** It stands on its own row, with the summary one click away.
- **Tool calls are grouped.** Consecutive calls fold into one compact block ("Ran 4 commands, used brain_add, 12s"), collapsed by default: one line per call (the command, or what it read, searched or edited), a status icon, the duration, running calls live and failed calls always visible. Click a row to expand its input, output and diffs, or copy the full input.
- **The browser tab shows what your agents do.** The favicon animates (a bobbing logo with a spinning ring) while agents work, and shows an amber dot (approval or question) or a red dot (error) with a count when you are needed. The title says it too: `(3) working · claude-manager` or `! Needs you · claude-manager`. It follows the live state the sidebar already uses, stops when nothing runs, and stays still with reduced motion.
- **Jump to latest in chats.** A floating down-arrow appears at the bottom of a Workspace or manager chat whenever you have scrolled up (with a count of messages that arrived meanwhile); click it, or press End or Cmd+Down (Ctrl+End), to jump to the newest message. At the bottom the chat stays pinned as output streams in; scrolled up, it never pulls you down.
- **Session names.** Chats and terminal sessions that claude-manager starts, resumes or forks get a short name (e.g. `manager claude-manager: Remotes redesign`) in the Claude Code prompt box, `/resume` and the terminal title, instead of a long auto-title. Your own `/rename` is kept. Chat titles never show the command-line prefix or a hand-over brief.
- **Connections with failover (Settings › Claude).** The single Connection card is now an ordered list of named connections (base URL, write-only token, optional expiry date). Auto uses the first healthy one; Manual prefers your pick but still fails over. Health comes from real errors (401/403 rejected until you replace the token; usage limit or 429 exhausted until its reset time; proxy down or 5xx is only retried). A successful Test, Recheck, Switch now or chat turn clears an Exhausted mark at once, and your own message always tries the connection. A failing chat restarts on the next healthy connection, resumes the same conversation and resends an unaccepted last message once. The current connection is sticky (no flapping), only registered connections are used, and every switch, rejected token and "all exhausted" is notified and kept in a Failover history. The card shows each entry's fingerprint (`…abcd·1a2b3c4d`), state, last real call, expiry warning (from 3 days before), who uses it, drag or Up/Down to reorder, Backups with Restore, and short help icons; a second row with the same token says "Duplicate of …" with Merge or Replace. `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` in settings env are shown masked with "Move to Connections". Meant for your own proxy tokens and API keys; rotating several Claude subscription accounts to get around limits may break Anthropic's terms. See docs/configuration.md.
- **Remotes page.** System › Remotes (`#/nodes` still works) lists the machines that run managers for you, under a summary strip (remotes, online, unread, blockers) and a sticky search and filter bar. Each remote is one compact row (health, version with a drift warning, last seen, tunnel, forwards, unread badge) that expands to latency history, free disk, Claude sign-in ("Unknown" when it cannot be read over ssh), Edit (name, ssh address, local tunnel port), Set attended or unattended, and Remove. Reports are one-line rows, unread first, the newest 5 and Show more, with kind and unread filters; Mark done marks a report read and handled on this computer only (nothing runs on the remote; `nodes ack` is unchanged). Adding a remote is a wizard with Test connection that explains the real ssh error. Each remote can keep a supervised ssh tunnel to its dashboard (on by default): the row shows connected, reconnecting (with the reason and a retry time), down or stopped, the latency, its own stable local port (5858, 5859, …), Start/Stop and Open dashboard. Everything updates live, with no Refresh button, and info icons explain Attended and Unattended, Mode, Protocol (a mismatch means: upgrade claude-manager on both machines), the local port and the Claude sign-in. The page works on the computer that runs claude-manager only, never for an agent. From the terminal: `claude-manager remotes add|list|rm|open|tunnel up|down`; `nodes status` also reports free disk. Both machines need this release; a remote on an older one is refused with an upgrade hint. `nodes.db` moves to schema v3, which older claude-manager refuses (rollback: drop the `remotes` and `forwards` tables and set `user_version` to 2). Any local user on the laptop who can reach the tunnel's local port reaches the remote dashboard and its session token, as with a manual `ssh -L`. See docs/nodes.md.
- **Readable remote addresses.** A remote's dashboard opens at `http://<label>.localhost:<port>/` (for example `http://noc-1.localhost:5859/`); nothing needs sudo or `/etc/hosts`. Labels are unique on the laptop (`-2`, `-3` on a clash) and the remote only answers to labels the laptop registered on it (`nodes label`, run for you on add, tunnel up, a new ssh address, a rename, and again when an upgraded remote refuses its name), never to any `*.localhost`. A remote on an older release keeps the 127.0.0.1 address with a hint to update it. Browsers that cannot resolve `*.localhost` names: the Remotes page detects this and falls back to 127.0.0.1 with a note, and `remotes open` does the same (it prints why); `remotes open --print` shows both addresses. `remotes list --json` gives each remote's `url`. See docs/nodes.md.
- **Port forwards per remote.** Besides the dashboard tunnel, forward any port of a remote to this laptop (`3000:3000`, with an optional remote host and label), so `http://localhost:3000` reaches the app running there. Each forward is its own supervised ssh tunnel bound to 127.0.0.1: it reconnects by itself and survives reloads and sleep. The Remotes page shows each forward live, with a link and a copy button. A busy local port is refused and the next free one is offered, and a warning appears when nothing listens on the remote side. CLI: `remotes forward add|list|rm <remote> <local>:<remote>` (writes are owner-only). Restart the engine once to turn forwards on.
- **Worker reports are verified before the manager trusts them.** Each report comes with one `[verify ...]` line comparing its claims (tests, build, typecheck, lint, fixed, commit) with the worker's own transcript, plus its model and a risk class. The manager is now the final gate: it clears what is unverified (diff, its own check or another model's review) or marks it `[unverified ...]`, and tags each claim in its report to you. Decisions record who established a claim (`by`) and the report id (`ver`). Reports are capped at 2500 characters, with the full text kept on disk. Each role's track record sets how closely its low-risk reports are checked, and the manager is told to relaunch a brief that already failed twice on sonnet or haiku on opus instead.
- **Hung, looping and overdue workers are caught by the host, not by you.** Every worker starts with a `PLAN:` and `EXPECT:` line (minutes and tokens), and every brief carries a time cap. A watchdog (no tokens) raises a one-line alert to the manager and tells you only if the manager does nothing for 5 minutes. A worker that makes 12 calls without progress, or fails the same way 3 times, must stop and re-plan, and the third time it is stopped. Work tokens are watched against a budget per role: past it the manager is alerted, past twice the role's budget the worker is told to stop and report PARTIAL. `claude-manager supervise report [--day <date>]` shows tokens spent and wasted per project and role; it is also sent as a notification after UTC midnight. Network bytes are not measured; a slow download shows as a long command.
- **The worker row shows supervision.** Elapsed against expected time (amber over, red over twice), a red alert badge, "owner" once escalated, who it waits on, and a verify chip (ok, needs, contradicted). The guide has `verify` and `supervision` topics, and `bun scripts/measure.context.ts` measures the manager's context cost per report and per session start.
- **Lessons per role.** A role whose report a check contradicted twice gets a short lesson on its next spawn in that project, and new workers start with a small context pack for their brief. Add your own with `claude-manager lessons add --role coder "<text>"` (`--role "*"` for every role); `lessons list` and `lessons rm <id>` manage them.
- **Brain notes say when they may be out of date.** Notes record where they came from, a note whose referenced files changed is marked stale (housekeeping archives it after 14 days), notes that may contradict each other are flagged, and `doctor` warns about both. The manager gets the notes closest to its current task first.
- **Compaction keeps the manager's working state.** At 70% context and again before compaction, the host saves the open tasks, decisions, pending verifications and the files the work touches, so the manager does not lose them when its context is compacted.
- **Role evals.** `claude-manager eval run --quick --label routine` runs one trial of the key task per role in a sandbox and measures success, tokens, time and turns; `eval list` and `eval compare <a> <b>` compare runs. A full run (`--trials 3`) prints a cost estimate first and needs `--yes` above $3. See docs/cli.md.

### Changed
- **Breaking:** **Shell API tokens are no longer used by chats.** `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` inherited from the shell or the host's own environment are ignored; only registered connections are used. If you relied on them, add the token as a connection: the Connections card shows a banner with Add from host environment (one click, the value is never shown). Bedrock, Vertex and custom headers are unaffected. `/api/claude/connection*` is replaced by `/api/claude/connections*`.
- **Your single connection moves to the new list on first use.** A custom connection becomes an entry "Default", an account connection a Claude login entry; the old file is backed up and nothing is rewritten until you save.
- **Restart engine is instant and keeps your work.** Running chats, workers and open approvals keep going through a restart, and dashboard terminals are never cut. The System card shows "Restarting…" and then what was kept, resumed and lost (a restart from the terminal reports there too), and install leaves the dashboard running while you have terminals open in it (Update ready, Restart dashboard).
- **Images you send stay in the chat.** Pasted, dragged and uploaded images (and tool screenshots) now show as thumbnails with name and size after a reload, resume or "Load earlier", open in a viewer (zoom, pan, next/previous, download, copy), are listed in the new Files card, and show why when one can no longer be loaded. They go to the trash with their chat and come back on restore, and a send that fails puts them back in the message box.
- **No page grows without end.** Memory notes and the archive ("Showing N of M", Show more), your answers, reminders, projects and saved managers are now paged or capped. The Logs tabs scroll inside themselves on a phone.
- **A remote dashboard explains instead of erroring.** Opened through a tunnel, pages that only work on the owner's computer (Remotes, Open folder, Restart engine, Publish, all-machines tasks) show "This is the <name> dashboard: remotes are managed from your laptop", with a button back to the laptop dashboard when known, instead of a raw 403.
- **Agents stay out of the new owner controls.** An agent's write to the tasks, nodes or remotes API asks you first. Agents are denied the feedback API and its secrets, the Telegram settings and state folder, updating Claude Code on remotes, and code that imports the secret-reading modules.

### Fixed
- **Quick restarts no longer leave the host off.** A fourth `host restart` within a minute used to stop the running host and then refuse to start the new one ("restart cap reached"); restarts you ask for no longer count toward that crash-loop guard, a restart that can't start a new host is refused before the running one is stopped (and says it keeps running), and "Restarted in" now counts from when you ran the command.
- **A manager suspended mid-work no longer fails silently.** When the budget guard, a "send now" or another host rule cuts a running turn, the manager shows Interrupted with the rule, "suspended since" (also in `managers show` and `nodes status`), you get a notification (Telegram too) and the node reports it, it reads "No person rejected this" on its next turn, and on an unattended node or in sleep mode it resumes once by itself; one that stays suspended with open tasks gets one alert.
- **The "Claude Code is older than required" banner no longer sticks.** It names the exact binary chats run and when it was checked (Re-check clears it at once), only warns when slightly below the tested version, runs the right updater (native, npm or Homebrew) with a plain reason when it fails, points out an older copy on PATH, restarts idle chats still on the old version, and can update Claude Code on your remotes from Settings › Claude.
- **Deleting chats from the chat list works again.** Deleting an open chat (alone or selected with others) no longer shows a raw "400: ids: name at least one chat" after stopping it. Chats that are still working are kept and named, ones already gone are counted, the confirm says how many open and earlier chats go, and errors are in plain words with Undo after a delete.
- **Sidebar rows stay where you put them.** Chats under a project, projects, worktrees, the Managers list, Home and the dock's Work card no longer jump when a chat gets busy or finishes: activity shows as a marker and a light highlight. Drag chats, projects and groups by their handle (or Alt+↑/↓, or Move up/down in the menu) and the order is saved for every device; new chats appear on top. "Sort by recent activity" in the filter menu sorts once, and "+N more" stays open.
- **A new chat starts as your Manager and stays one.** The team you picked is no longer lost when you switch projects or open a folder; a project's default team is honoured, plain Claude runs only when you choose it, and if the team cannot start you see why and choose Retry or plain Claude (for that message only) yourself. Saved "Manager" picks from older versions, mostly left by links, are cleared once, so each project's default team applies again. Continuing an earlier or outside session keeps the agent it ran as (plain Claude when none was recorded).
- **A CLI message sent right after "Context compacted" no longer disappears.** The compaction summary is now told apart by its text, so a message the CLI replays right after the boundary shows as itself, and the "Context compacted" row keeps the real summary.
- **A chat started by a CLI or peer message is titled by the message text**, in the top bar and the sidebar, not by the `[claude-manager] Message sent with the command line by cli:` prefix. Older chats read clean too.
- **Workspace: Remove from Workspace takes effect at once.** The project leaves the sidebar right after you confirm, instead of staying until a page reload. If it was the open project, the page moves to the next one and Undo brings you back. Undo, Restore and opening the folder again show it again at once, and a failed refresh of the project list keeps the list and shows a note with Retry instead of an error page.
- **Workspace: Move up and Move down work from the project menu.** They used to do nothing because the menu held a stale copy of the row.
- **Menus and tooltips draw on top and stay on screen.** They no longer open behind a panel, and on a phone a tooltip shifts into view instead of running off the edge.
- **A newly joined node no longer fails its first reports.** When several managers reported at once on a fresh node, some failed with "database is locked"; `nodes join` now sets up the node's database first.

## [3.21.0] - 2026-12-11

### Added
- **Sleep without an end, and unattended nodes.** `sleep on --until off` (or `never`) sleeps until `sleep off`; `--for 90m|8h|3d` and `--until <time|ISO date>` have no 24 h cap, and a plain `sleep on` is still 8 h. `sleep status` and the dashboard say "until you wake it", the dashboard form has an "Until I wake it" choice and 8 h, 1 d and 3 d, and extra turns now count per manager session and local day (shown in `sleep status`), so an endless sleep keeps a nightly brake. A machine joined with `nodes join` is unattended by default: its managers' prompts are decided at once as when you sleep, `nodes attended on|off` (owner only) changes it, and `sleep off` does not. A manager can no longer turn sleep on, off or longer by itself.
- **Workspace terminal and autosave.** A Terminal tab opens real shells in the project folder: several tabs, an activity dot, a port badge when a dev server prints its address, and the shell survives a page reload. Files save themselves about a second after you stop typing, with a visible saving/saved state. When Claude or another program changes a file you have open, it reloads by itself (undo still works); if you were editing it too, a banner lets you compare, take the disk version or keep yours. Tabs and the file tree mark unsaved, saving, conflicting and Claude-changed files. Phone pairing is hidden for now while it is on hold. The Preview tab shows your site: static HTML, or your dev server (Vite, Next, bun --hot) through a proxy with live reload, phone/tablet/desktop widths, and a console and errors panel; suggestions offer to start the dev server and preview it in one click, open the file at an error line, or ask Claude to fix a failing test.
- Projects sidebar: git worktrees nest under their repo as branches (branch name, last active time, dirty and merged markers) with a collapsible "N worktrees" row. The Projects page nests worktrees the same way (a repo that is not opened gets a "not opened" parent, never a lone worktree row), and temp or removed folders wait behind one toggle. Projects in temp folders or whose folder is gone move to one folded "Temporary & removed" group, hidden from search, and drop out after 7 idle days (nothing on disk is deleted for that).
- Automatic worktree cleanup, always on, a minute after host start and then daily: dead worktree records are pruned, and a worktree that is clean, merged and idle for over 3 days is removed with its merged branch, using plain git (never forced). Dirty or unmerged worktrees and Claude Code's own `.claude/worktrees` are never touched. Run it yourself with `claude-manager projects clean [--dry-run]` or "Clean up now" in the sidebar group header.
- Managers and workers are told to avoid git worktrees and to remove one right after merging.
- Feedback channel: `claude-manager feedback --kind bug|idea|question --title "..."` (and the `feedback_send` tool) sends a bug report, idea or question about claude-manager to its maintainers. Secrets, absolute paths and project names are removed first, and the report waits in a local queue until the server takes it (the host retries every 10 minutes). The maintainer's manager reads new items with `feedback inbox`, sorts them with `feedback triage`, and sees a count at session start. Add the device token with `claude-manager secret set cm-feedback-token`. See docs/feedback.md.
- A manager can answer its own workers' permission prompts: `claude-manager managers approve|deny <approval-id> --reason "..."`. On by default (`managerApprovals`; only you can change it): the manager reads the request itself, must say why, and is told about each prompt. It answers one request at a time, never overrides a Block, only works from the manager's own session (a worker can't), and every answer is recorded in the decision log. You can still answer first. While you sleep, a prompt waits `managerApprovalGraceMin` minutes (1 to 10, default 2) for the manager, then is denied as before.
- Nodes: run managers on other machines (for example an always-on office Mac) and have them report to the manager on your laptop. `claude-manager nodes add <name> --ssh <alias>` registers a machine over SSH. Every manager there then knows it is a node and reports progress, blockers and questions with `claude-manager nodes report`. While your laptop is awake, reports arrive at once over a supervised SSH stream; while it is closed, they wait on the node and arrive when it opens again. Nothing is lost or duplicated, and nothing listens on your laptop. `nodes list`, `nodes digest`, `nodes ack` and `nodes send` (limited per hour) work from the laptop, and the dashboard shows a notice when new reports arrive. Reports are shown to you as data, never followed as instructions. Optionally (`nodes.escalateAfterMin`), a node sends urgent reports to your notify command when the laptop has been away too long. macOS and Linux only. See docs/nodes.md.
- **Message a manager while it works (web dashboard).** The Workspace composer no longer locks during a turn, or while a bot runs for minutes. Send writes to the manager at once; Claude Code reads it at its next step of the running turn, and the chat shows "Sent — <name> will see it at its next step" until then. **Send now** (or Ctrl/Cmd+Enter) stops the turn first and sends the message next. Stop stays its own button and Esc still stops. Workers keep running.

### Fixed
- Nodes and SSH on macOS: `nodes` calls now set their own PATH on the remote (`$HOME/.local/bin`, or `CLAUDE_MANAGER_INSTALL_DIR`), so they work on a Mac whose login shell is bash, where sshd ignores `~/.bashrc` and `ssh host claude-manager` said "command not found". `doctor` no longer reports a false ok there: it warns and suggests `chsh -s /bin/zsh`, and `install` writes the `~/.zshenv` PATH block on macOS whatever the login shell is.

### Changed
- Fewer knobs, smarter defaults. Notifications work out of the box: with no `notifyCommand`, claude-manager uses the system notifier (macOS notification, or `notify-send` on Linux). A node blocker, approval or alert you have not read now reaches you after 30 minutes (`nodes.escalateAfterMin`, was off).
- `sleep on` asks nothing and works outside a git repo. A sleeping session continues up to 50 times by default (was 10). Hiring one of your own local agent files asks nothing.
- `doctor` fixes problems that belong to claude-manager itself (it adds one line to a repository's `.gitignore` for `.claude/settings.local.json`) and no longer nags with warnings about your own setup.
- The budget is one switch, `smart.budget.enabled`. Off (the default): spend is tracked and you get at most one notice a day once it passes the daily guide; nothing is paused. On: managers pause at the limits, as before. A config that saved a limit (global or per manager) without the switch counts as on, and a weekly-only or per-manager-only one gets no extra $20 daily limit. The budget never downgrades a model on its own any more (the silent saver mode at 80% is gone).
- The number of managers that may run at once follows the machine (half the cores, 2 to 8, at most one per 2 GB of RAM). A value you set with `hostMaxManagers` still wins. At the cap, the oldest quiet manager is suspended to make room and the start says so; only when every manager is busy is the start refused.
- The messages one node may receive from the laptop manager are capped at a fixed 30 an hour.

### Removed
- Settings that nobody needed to tune are now fixed: `archiveEmptySessions` (empty sessions are always archived; the checkbox and `/api/sessions/settings` are gone), `hostIdleSuspendMin` (30), `workspaceIdleStopMin` (10), `approvalTimeoutMin` (60), `crashMaxResumes` (3), `crashWindowMin` (10), `brainCheckpointMinIntervalMin` (10) and `nodes.messagesPerHour` (30). Old config files that still have these keys keep working; the keys are ignored and dropped on the next save.

## [3.20.1] - 2026-12-11

### Fixed
- Sleep mode with Protection off no longer leaves a manager's or worker's prompt waiting for you until its 1 h timeout: while you sleep the host denies it at once, and the manager queues it in its sleep report. This also covers managers that were already running when sleep started.
- `sleep on` now lists the manager sessions already running, which keep the permission mode they started with until restarted.

## [3.20.0] - 2026-12-10

### Added
- Secret vault: `claude-manager secret set <name>` stores a secret once, in the macOS Keychain or a private file on Linux. Agents run commands with it through `secret exec <name> --stdin -- <cmd>` and never see the value: it never appears in prompts, logs or arguments, and it is masked in the command's output, including its base64, hex and URL-encoded forms. Only you can set or remove a secret, at a terminal. With Protection on, agents that try to read the store directly are stopped. Managers and workers are told never to put a secret in a brief.
- `ownerLanguage` setting (for example `claude-manager config set ownerLanguage Indonesian`). Every manager and worker then writes to you in that language, while code and docs stay in English. Only you can change it.
- A waiting manager now says what it is waiting on: its workers (with how long each has run), you (a pending approval), or a timer. This shows in `managers list` and `managers show` and on the dashboard.
- `ssh <host> 'claude-manager …'` now works without a login shell. `install` and `update` add a small PATH block to `~/.zshenv` (zsh) or `~/.bashrc` (bash), and `uninstall` removes it. `doctor` checks it.

## [3.19.0] - 2026-12-10

### Added
- `claude-manager managers message <id> --text "…" --wait` sends a message and waits for the manager's reply, then prints it (`--json` for scripts, `--timeout`, default 30m). `managers wait <id>` blocks until a manager is idle, and `managers reply <id>` prints its last reply. These make it easy to drive a manager from a script or over SSH.
- `managers outside` shows each session's peer address, which you can use to message it from another Claude session.
- `claude-manager brain export` and `brain import <file> [--dry-run]` move notes between projects or machines and keep their sections, reasons and pins. `brain list --json` now includes `section` and `why`.
- Notification sounds: choose a sound for "asks for confirmation", "turn ended" and "all tasks done" (no worker still running), or turn each off, under Settings › Sounds or with `claude-manager sounds`. Use system sounds or add your own mp3/wav/aiff/m4a, test each with ▶, and set the volume. If you already play sounds with your own `afplay` hooks, **Adopt** moves them here and removes the old hooks (your settings are backed up first). No sound plays for permission requests while sleep mode is on. Off by default.
- `claude-manager doctor` checks that Claude Code can sign in with the account the host uses, and explains how to fix it when it cannot (for example over SSH on macOS, where the login keychain is not available).

## [3.18.0] - 2026-12-08

### Added
- Windows: `claude-manager service install` now runs the dashboard as a Task Scheduler task for your user (no admin rights needed). It starts at every login without a console window, comes back by itself if it crashes, and `service start|stop|restart|status|logs|uninstall` work as on macOS and Linux. Stopping it never leaves a dashboard holding the port.

### Fixed
- Windows: `claude-manager update` no longer fails at the end with "EBUSY: resource busy or locked" and "going live failed", and no longer warns "could not remove the old executable … EFAULT". A leftover old copy is removed on the next update.

## [3.17.0] - 2026-12-08

### Changed
- The manager cleans up after itself: once a branch is merged or dropped it removes the worktree and branch at once, keeps workers' temp files out of the project, and names any leftover it could not remove in its final report.
- The manager watches for files and artifacts the project no longer uses (stale plans, old outputs, unused code) and suggests removing them to the owner, with their size and why. It deletes only what the owner approves.

### Fixed
- **macOS app:** Export agent file now opens a Save dialog (Downloads by default) and the notice says where the file went, with Show in Finder. Before, the app showed "Saved" but wrote nothing. In a browser the notice says the file is in the browser's Downloads folder.
- **macOS app:** dialogs (install, confirm, search, menu) are no longer see-through. Their panel was painted with the 50% black meant for the backdrop behind them, so the page showed through.
- Undo of a deleted chat no longer misses the chat when it comes right after the delete. On Windows the chat folder's timestamp could stay the same, so the restored chat was not read back until later.
- Tall confirm dialogs, such as installing an agent file with many files and teams, stay inside the window: only their middle part scrolls, and the title and buttons stay in view.

## [3.16.1] - 2026-12-08

### Fixed
- **Windows:** the confirm command printed by `hire <file>` shows the path with single backslashes.
- **Windows:** config writes from several claude-manager processes at once no longer fail with EPERM while Windows finishes deleting a stale lock.

## [3.16.0] - 2026-12-08

### Added
- **Share an agent as one file.** `claude-manager export <name>` (or "Export agent file" on the agent's page) writes `<name>.agent`. Send it any way you like (AirDrop, USB, email, chat, a cloud drive), and the receiver installs it with `claude-manager hire <file>`, by dropping it on the dashboard, with "Install agent file…" on the Agents page, or on a Mac by double-clicking it.
  - **Checked on install:** every file is checked against its checksum, and nothing runs at install time. A file exported from a market version keeps the market's signature and shows as signed. Others show as "Unverified".
  - **Code needs your consent:** an agent whose skill contains code installs only after you agree, with a red warning when no market reviewed it.
  - **Versions:** a newer file asks before it updates, shows what changed and keeps a backup of your edits. The same file again changes nothing. An older file needs `--allow-downgrade`. An agent with the same name from someone else is installed as `<name>-2` instead of replacing yours.
  - **No secrets in the file:** export refuses to write a file that contains something that looks like a token or key, and names the file and line.
- **Skills field** on the agent form in the dashboard, matching `agents create|edit --skills`.
- `market update --allow-downgrade` (and an "Install the older version" tick in the dashboard) to go back to an older version on purpose. A plain update never downgrades: if the newest version was withdrawn, it says so and keeps yours.

### Fixed
- **Windows:** after `install.ps1`, `claude-manager` works in the same PowerShell window. Double-clicking `claude-manager.exe` now explains that it is a command-line tool instead of flashing closed.
- **Windows:** skill scripts published from Windows keep their executable mark when they start with `#!`, so they run on macOS and Linux.
- Undo of a chat delete or "Empty archive" keeps chats archived; restoring a chat whose transcript Claude Code recreated puts it beside the live one instead of failing; the chat trash is emptied after 30 days.
- A market can no longer add arbitrary agents to a hired division's team; only real claude-manager and Claude Code agents are accepted.
- The terminal session view reads transcripts only when they change, and a removed file no longer causes an error.
- Turning the status line off before installing claude-manager is now remembered.
- Agent files now write preloaded skills as the YAML list Claude Code documents (`skills:` with one `- name` per line). Exporting an agent lists the preloaded skills it can't include, and installing warns about skills you don't have.

## [3.15.0] - 2026-12-07

### Added
- **Bots with an Agent Skill from the market.** A market bot can now bring its own skill folder (instructions, scripts and reference files), installed next to it in `~/.claude/skills/<name>/`. Needs agent-market 0.3.0 on the market side.
  - **Checked before install:** every file is checked against the market's signature before it is written; a damaged or altered file is refused.
  - **Your consent for code:** a bot whose files contain code shows the file list and installs only after you agree (`--accept-code`, or the checkbox in the dashboard). Agents can't give this consent. An update that changes code asks again; a change to text files only does not.
  - **Your edits are safe:** if you edited an installed skill, update asks keep or take, and take (or `fire --force`) backs up your copy first.
  - **Publish with a skill:** publishing a bot also sends its `~/.claude/skills/<name>/` folder. The preview lists every file, and scripts are checked for secrets.
  - Divisions whose members carry code can't be hired in one go yet; hire those bots one by one. Project-level installs skip skill bots with a warning.
- **Skills for your own agents:** `agents create|edit --skills <a,b|none>` preloads skills, and `--prompt <agent.md>` takes description, tools, skills and model from the file's front matter.
- **Divisions publish and hire with their full team,** including bots that come with claude-manager and Claude Code's built-in agents. Hiring warns about members your claude-manager lacks.
- **Terminal sessions in Workspace.** Claude Code sessions you start in your own terminal appear under their project with a live, read-only view of the chat, its workers and what needs you.
- **Message a running worker** from its side panel. The note goes through the chat's manager, and the reply shows in the worker's live steps.
- **Worker tree and panel:** nested workers show under their card with step, time and tokens; click any worker for its brief, tool calls, report and a Stop button.
- **Chat clean-up:** delete chats to a trash with Undo, archive, bulk actions, Clean up, and remove stale worktree rows. Running chats can't be deleted.
- **Project menu:** rename a project, copy its path, or remove it from Workspace (files on disk are never touched) and restore it later. "+N more" opens all chats.
- **Fold the chats panel** (⌥H) and drag the divider between projects and chats; both are remembered.
- **Status line setting:** Settings has its own on/off entry for the claude-manager status line, on by default.
- Workspace chats show live worker cards (bot, worker name, task, current step, elapsed time) instead of "Used 1 tool", a team strip above the composer, working bots first in the team list, and who is working on the sidebar spinner.

- **Publish to agent-market.** Share bots and divisions you built locally without rebuilding them on the market.
  - **Connect:** add your market token once in Settings › Market. It is stored only for you and is never shown again.
  - **Bots:** use "Publish to market" on an agent's page. You see lint results, a secret check and the exact file plus a diff before you confirm. After you edit the bot, "Publish update" bumps the version.
  - **Divisions:** "Publish division" uploads the division as a pack with its members. If the market reviews them first, it waits and resumes later.
  - **Existing listings:** "Link to existing" adopts a bot you had already rebuilt by hand on the market.
  - **CLI:** `claude-manager market publish <agent> | --division <id> [--dry-run]` and `claude-manager market token set`. The token is read from stdin, never from an argument.
  - Your manager may publish with your saved token (on by default; turn it off in Settings › Market). Agents can never read or change the token, and every publish is logged.
- **Workspace projects sidebar.** The project dropdown is replaced by a sidebar you can collapse (⌘⇧\).
  - **Groups:** create, rename and colour groups, and drag projects and groups to arrange them.
  - **Markers:** each project shows when it is working, needs you, or has an unread reply. A bell collects everything waiting on you.
  - **Organise and find:** pin projects and chats, filter by status or group, and jump with ⌥1–9. ⌥N opens the next chat that needs you.
  - **At a glance:** each project shows its git branch, uncommitted changes, worktrees and today's cost.
- **`/division` in Claude Code.** `/division` lists your divisions, and `/division backend` switches this project to Backend's manager. Then type `/restart`. The status line hints at it when you have more than one division.

### Changed

- **Sidebar footer:** engine and sync status are now one System card. Click it for details and actions: Restart engine, Sync now, Logs and Machine. The theme is one button that cycles System, Light and Dark.

### Fixed
- **Engine restarts no longer cut busy chats.** Restart and install wait or refuse while a chat has running work, naming it; `--when-idle` waits, `--force` cuts. A chat stopped by a restart says so, with "send a message to continue".
- **The status line no longer switches itself off** when Claude Code rewrites or restores `settings.json`; only turning it off yourself keeps it off.
- The chat's team list no longer shows every bot as Idle while workers run, and a terminal chat is no longer paused (stopping its workers) while a worker is still busy.
- Sort and group menus (Divisions, Agents, Market) no longer open by themselves at the top-left when a page loads.
- Division cards, team rows and team chips drop the coloured left border; a small colour dot marks the division instead.

- **"Sync stalled" false alarms:** the warning showed during normal, slower sync runs. It now shows "Syncing…", and only says "Stalled" when one step has been stuck for a minute or more (five for reading transcripts). It also names the stuck step.

## [3.14.0] - 2026-12-06

### Added

- **Every manager and bot looks like itself everywhere.** Each manager and bot has one face and one nickname on every page. Each division's manager now has its own name and face (Default stays Max), so teams are easy to tell apart.
- **Home** leads with your managers and their bots, showing who is working right now, and a "Your teams" strip.
- **Managers:**
  - Click a row to peek at it in a side panel.
  - The manager page is titled by the manager's name, with a live team roster.
  - Each division manager has a profile page.
  - Sessions started outside the dashboard sit in the same Live table, with Continue.
- **Agents and Divisions:**
  - Cards show who is working.
  - Divisions show their members as a face stack in their own colour.
  - Agents and divisions have quick peek panels.
- **Usage** shows spend by team: each manager with its top bots, and "Outside teams" for everything else.
- **⌘K** finds bots, managers and divisions by name. The top bar shows who is working.
- **Logs** read as plain sentences that name the right manager, for example "Hazel (frontend manager) started a manager".

### Changed

- **Shared look:**
  - Notices use one toast style, with at most three at a time; they stay clear of bottom action bars.
  - Empty pages share one style.
  - Plain menus replace the browser's dropdowns.
  - Grid/list choices and tabs are kept in the page address.
- **The sidebar has five groups.**

### Fixed

- **Restarting the engine** (for example during an update) could leave the old engine running alongside the new one. It could also start a new Claude summary during shutdown, spending tokens, and ignore the stop signal.
  - The engine now stops within 20 seconds and starts no new work while stopping.
  - A restart waits for the old engine to exit before starting a new one.
  - A memory summary that was still waiting when the engine stopped runs the next time that session is active.
- **Privacy mode** now also hides division project folders.
- **Machine and ⌘K** show Windows project names correctly.
- **Workspace** reopens the project and chat you were last in, instead of the first project.
- **Rate limits:** when your Claude account hits its rate limit, chats now say so ("Your Claude account hit its rate limit") instead of "Something went wrong on Claude's side". A message sent meanwhile shows as queued instead of "Sending…" forever.

## [3.13.1] - 2026-12-05

### Added

- **Windows 10 (1809 or later) and Windows 11, x64 and arm64.** Install in PowerShell with `irm https://github.com/makurosolusi/claude-manager/releases/latest/download/install.ps1 | iex`. No admin rights are needed. The binary's folder is added to your user PATH, and `claude-manager update` replaces the running `.exe` safely.
  - The Protection hook clears `BUN_OPTIONS` and `BUN_BE_BUN`, and blocks when it fails.
  - The dashboard and engine run without console windows.
  - The engine talks over a named pipe, and each side proves it holds a key only you can read.
  - Builds are unsigned for now, so SmartScreen asks once ("More info → Run anyway").
  - The native Windows app comes in a later release. See [docs/install.md](docs/install.md#windows).
- **Settings** gathers every setting in one place: General, Claude Code, Protection, Budget, Managers, Market, Access and Service. It has search, deep links and ⌘, (Ctrl+,). The sidebar's Collapse button moved to the top (⌘\).
- **Workspace leads with your team.** A new chat shows the manager, its bots and starter tasks that use them. In a running chat:
  - every reply shows who answered and which bots took the work;
  - a live strip shows what each bot is doing;
  - plans appear as a checklist;
  - delegation cards show the files touched and the result;
  - each turn ends with a recap and a footer (model, time, Copy, Retry, Ask a bot).
- **Files panel:** select several files or folders (⌘/Shift-click, ⌘A) and drag them into the chat as `@` mentions. You can also delete several at once, with a confirm.
- **Jobs:** edit a job and run it now, from the side sheet, the API or the CLI.
- **Logs** say what each notice was about in plain words; you can turn the detail level down (`logDetail`). Secrets are masked.
- **Redesigned pages:**
  - Reminders: a grouped, keyboard-first list with quick add like "tomorrow 9am".
  - Memory: two panes, readable names and search.
  - Projects: cards, list and tree views, with insights.
  - Sessions: readable titles, a summary strip and a side panel.

### Changed

- **New agents join no team until you pick one.** Before, created, hired and market agents all landed on Default. Default now keeps its own team list; your current Default team was kept as it was.
- The Home quick-send box is gone; start chats from Workspace.
- Managers and workers installed by claude-manager now keep their test and CI loops short: they run targeted tests while iterating, use one blocking CI watch and set timeouts. Updating rewrites the agent files, but files you edited by hand are left alone.

### Fixed

- **Security:** local-only dashboard routes now require a real loopback connection with no proxy headers. Before, a request through a reverse proxy could pass as local. This affects 3.12.x only when the dashboard is exposed beyond this computer.
- Protection now reads Windows program names (`claude-manager.exe`), and cmd and PowerShell commands, on every platform.
- Chat Markdown renders inline code inside bold text and lists correctly, and very large or hostile replies can no longer freeze the page.

## [3.12.2] - 2026-12-04

### Added

- **Claude Code location** on Claude › Settings: shows where Claude Code was found and its version, and lets you set a custom path (checked with `--version`) or go back to automatic. The same field appears on the "Claude Code not found" card. From a terminal: `claude-manager config set claudePath <path>`. Only you can change it; agents cannot.

### Fixed

- The macOS app (most visibly on a fresh install) could say Claude Code is not found and the host is down, even though `claude` worked in Terminal. claude-manager now looks in the usual install folders (`~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin` and npm's) as well as your PATH, notices a newly installed Claude Code within seconds, and the background service gets those folders on its PATH while keeping any settings you gave it.
- Starting or continuing a chat starts the background engine when it is down, so a first chat no longer asks you to press Start. An engine you stopped yourself stays stopped.

## [3.12.1] - 2026-12-04

### Added

- **macOS app for Intel Macs.** Each release now has `claude-manager-macos-x86_64.app.zip` and `.dmg` next to the Apple silicon (`arm64`) ones, and the in-app updater picks the right one. The release notes and README say which to choose (Apple menu › About This Mac: Chip means Apple silicon, Processor means Intel). The app needs macOS 13 or later.

## [3.12.0] - 2026-12-04

### Added

- **The macOS app updates itself.** "Check for Updates…" in the app menu and the menu-bar item, plus an automatic check once a day (can be turned off). The dialog shows the new version and its notes with Install and Relaunch, Later and Skip This Version. Installing downloads the app, checks its checksum, bundle and signature, swaps it in, restarts the engine on the new version and reopens the app; if the new app fails to start, the old one is put back. Your data in `~/.claude-manager` is not touched. Install this version by hand once; later versions arrive through the updater.
- `claude-manager setup update-check` and `setup update-stage` (with `--json`), used by the app.

### Changed

- Updates (app and `claude-manager update`) are only downloaded over HTTPS from GitHub; the release-source overrides now work only in test mode.

## [3.11.0] - 2026-12-04

Workspace puts your managers, divisions and their bots front and centre.

### Added

- **Team badge** in the Workspace header for a manager or division chat ("pencari data · 2/2 working"). It opens a team view with each bot's face, purpose, current task and time, model, spend, and Stop, Pause and Resume.
- **Delegation cards** in the chat ("Delegated to researcher: Find 2025 regional sales sources") with live status, plus the faces of the bots working right now above the composer.
- **Context and cost meter** in the header ("62% left · $0.42").
- **Bypass permissions** in the mode menu, in a warning colour and only after you confirm. It stays for that chat, is never saved as a project default, and falls back to Ask first with a notice when Claude Code's settings turn bypass off.
- **Recents housekeeping:** a ⋮ menu on every chat (Rename, Select, Delete), Clear per date group, Shift/⌘-click multi-select with Delete selected, and an Archived view with Restore. Delete archives the chat; the conversation file stays on disk.

### Fixed

- Choosing a hired division (or Manager) in the agent menu no longer shows as "Claude" once the chat starts. The chat always ran as the division; the page now recognises it, and the choice is remembered per project.
- Delegation cards appear where Claude hands work off in the reply, not above its first sentence, and Copy and Retry show once per reply.

## [3.10.0] - 2026-12-04

### Added

- **Update Claude Code** button on the "Claude Code is older than required" banner: it runs the update, shows the new version ("Updated to 2.1.335"), and says so when another `claude` on your PATH has a different version. Only on this computer; hidden on a paired phone and in the read-only dashboard.
- **Restart Engine** in the macOS app menu and menu-bar item: restarts the background engine and the dashboard, asks first when chats are working, and reloads the window when it is back (with Retry if it isn't). Also `claude-manager host restart` in Terminal.
- A **Reload** button on the "engine is not running" cards.

### Fixed

- After `claude update`, the outdated banner kept showing the old version until the engine restarted. The version is now read again every 5 minutes and right after an update.

## [3.9.1] - 2026-12-03

First published release with these changes; the 3.9.0 tag was never published because its build failed.

### Added

- **Open folder…** in Workspace, in the browser as well as the macOS app: a folder browser with Home, Desktop, Documents and recent folders, a breadcrumb, a path box you can type or paste into, git badges and "Show hidden folders". Also on ⌘O.
- **New project…**: give it a name, pick a location (default `~/Documents`), optionally initialize git, and Workspace switches to the new project and starts a chat.
- Both refuse system and credential folders (such as `/etc`, `~/Library` and `~/.ssh`), never overwrite an existing folder, work only from this computer, and are turned off while privacy mode is on.

## [3.8.0] - 2026-12-03

Workspace redesigned to look and work like a real app, plus sign-in, Open Folder and idle pause.

### Added

- **Sign in from Workspace.** When Claude Code is not signed in, a "Sign in to Claude" card opens the browser sign-in; nothing is typed into claude-manager and no token or email is read. When Claude Code is missing, the card shows how to install it. The rail shows whether you are signed in.
- **Open Folder** in the macOS app: File › Open Folder… (⌘O) or "Open Folder…" in the project picker adds any folder as a Workspace project. The page never sends a path; the folder comes from the macOS panel. From the command line: `claude-manager projects add <dir>`.
- File pickers (attach, upload) now work inside the macOS app.
- **Idle pause.** A Workspace chat that sits quiet for 10 minutes (`workspaceIdleStopMin`) is paused to free up room and marked "paused" in Recents; your next message picks up where it left off. A chat that is working or waiting for your approval is never paused.
- Files panel: icon toolbar, file filter, file-type icons, and a right-click / ⋮ menu (Open, Mention in chat, Copy path, Download, Rename, Delete). Ignored folders such as `node_modules`, `dist` and those in `.gitignore` are dimmed and listed last.
- Editor tabs with an unsaved dot, a breadcrumb, Markdown Edit/Preview, and Save that lights up only when there is something to save (⌘S).
- Changes: counts on the tab, inline or side-by-side diff, and Undo that asks in plain words first.
- Rail: chat search, Recents grouped by Today, Yesterday, Previous 7 days and Older, and rename or close per chat. Chats are titled from their first message.
- Shortcuts: ⌘B toggles the panel, ⌘⇧O starts a new chat. Small confirmations appear for saved, uploaded, undone and copied.

### Changed

- Workspace now uses the whole window: the dashboard menu shrinks to icons, and the page title bar and cost footer are hidden there. The panel can be resized by dragging and remembers its width.
- Shorter composer chips (agent, model, mode), compact starters, and Copy and Retry on replies; tool steps fold into a timeline.
- Approval cards show Allow, Always allow and Deny in one row, with what "Always" remembers listed below them (also on the Managers page).

### Fixed

- ⌘S with two files open saved the wrong file.
- Code in the editor could open scrolled sideways after switching tabs.
- Building the macOS disk image no longer fails with "No space left" on some Macs.

## [3.7.0] - 2026-12-03

Workspace: a claude.ai-style page for Claude Code, with files, an editor and Undo.

### Added

- **Workspace**, first in the sidebar. Chat with plain Claude, a manager or a division in a project, using your installed Claude Code and your own login. Replies stream, Stop or Esc interrupts, thinking and tool steps fold into plain sentences, and every reply has Copy.
- Approval cards with Allow, Deny and an "Always" option that names exactly what Claude Code will remember (for example "Allow all edits for this chat"). A Protection deny always wins.
- Mode chip that shows the mode Claude is really running in and switches it live (Ask first, Edit automatically, Plan and more); model chip that remembers your last choice per project.
- Image attachments, drag-and-drop or paste; other files are saved in the project's `uploads/` folder and mentioned in the message. A `/` menu lists Claude Code's commands and skills; `/clear` starts a new chat.
- Recents with every past chat of the project; open one to continue where you left off.
- Files, Editor and Changes panel: browse, create, rename, delete and upload files; edit them in a built-in editor that works offline; see what each reply changed with a diff and a "3 files changed +12 −4" summary; Undo a file, a whole reply or your own edit, with a warning when the file changed since. Undo history is kept separately and never touches your project's `.git`.
- Plain-language cards for when Claude is not running, not signed in, not installed, or when too many chats are open (with Stop buttons).

### Changed

- The macOS app in each release is built on a dedicated Mac runner, so it ships with every release.

### Fixed

- Claude's reply no longer disappears from the chat when Claude thinks before answering (also on the Managers page).
- After `/clear`, the chat, its history, backups, memory notes and the terminal view follow the new session instead of the old one.

## [3.6.1] - 2026-12-03

### Fixed

- On macOS the background dashboard no longer stays down after an update while macOS waits for you to allow access to your Documents folder. It starts first and checks access afterwards; `service status` and `doctor` say when macOS is waiting, and `claude-manager update` reminds you that macOS may ask again.

## [3.6.0] - 2026-12-03

Hire a whole division from a market in one step, set everything up from the macOS app alone, and point dashboard chats at your own Anthropic-compatible endpoint.

### Added

- **Division packs**: the Market has a Divisions tab. A division from agent-market (its purpose, rules and up to 15 agents pinned to versions) is hired in one step: a preview first shows which agents are new or already hired, their tools and risk, and the full rules; then everything is created together or nothing is. The division shows a "From pack" chip. Deleting it can also fire the agents it hired, keeping any used by another division or edited by you. Every pack and agent is checked against the market's signature before anything is written.
- **Connection** on the Claude page: keep your Claude login (default) or use a custom endpoint (`ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`) with a Test connection button. It applies only to chats, terminals and helpers that claude-manager starts; Claude in your own terminal is unchanged. The token is stored only on this machine and is never shown again.
- The macOS app sets everything up on first launch: the `claude-manager` command in Terminal, the Claude Code setup, and a check that Claude Code is installed. Also `claude-manager setup status|apply|repair|remove-cli`.
- `bun run build:native` can sign with a Developer ID and notarize when the `CM_SIGN_IDENTITY` and notary variables are set. Every release now attaches the macOS app (arm64 zip and dmg, checksum in `SHA256SUMS`), with the same CLI and version as the release. It is signed and notarized when the signing secrets exist (the job fails rather than falling back to ad hoc, and checks the result with `spctl` and `stapler`), and signed ad hoc otherwise.

### Changed

- `claude-manager update` run from the app's own program tells you to update the app (`update --check` still works).
- Bot faces moved out of the sidebar; open them from an agent's face picker or the command palette.

### Fixed

- The sidebar scrolls on short windows, so the bottom items and the host status are never cut off (dashboard and macOS app).

## [3.5.1] - 2026-12-03

Ships everything listed under 3.5.0: that tag was never released because a test failed in the release build.

### Fixed

- A manager page no longer fails when the host reports a manager without its approvals list.
- Tests no longer depend on the order they run in, so the release build is reliable.

## [3.5.0] - 2026-12-03 (not released)

3.5 rebuilds the Agents, Divisions, Market and Managers pages to production standard, shows only the managers that are really running, and adds a macOS app.

### Added

- `bun run build:native` builds a macOS app, `claude-manager.app`: the dashboard in its own window with native menus (copy and paste, Settings, Reload), a menu-bar item with the approvals waiting, and the manager bot as its icon. It starts the dashboard or reuses a running one. The build also makes a zip and a dmg; the app is signed ad hoc, not notarized. See docs/native.md.

### Changed

- The **Market** page works like an app store: a first-run welcome that can connect to an agent-market running on this machine, an add-market preview with the agent count and key fingerprint, search with category chips and sort, cards with a Hire button, an agent page with Overview, Permissions, Versions and Reviews tabs and a trust panel, division picking when you hire, and an Installed list with status, last check and an actions menu.

- **Agents**: My team and Available tabs, filters by source, division, model, status and updates, grid or list (remembered), whole-card click, a ⋯ menu (Add to division, Duplicate, Disable, Update, Remove or Fire), bulk actions, and an agent page with Overview, Prompt, Tools & permissions, Model & effort, Source, Usage and Danger zone tabs. Removing a hired agent asks you to type its name.
- **Divisions**: search, sort, grid or list and a ⋯ menu on the list; a division page with Overview, Team (grid by default, open an agent, remove with confirm and Undo, bulk remove), Projects and Settings (unsaved-changes bar) tabs; deleting needs the division's name typed; duplicate names are refused.
- **Managers**: one "Running now" list built from the processes that are really running (including `claude` started through a wrapper, with `--continue`, or with the agent from project settings), with real Working/Idle status, source (Dashboard chat or Terminal), division, workers and cost; managers that are not running sit in a collapsed "Saved managers" section; filters, search and a ⋯ menu per row; Autopilot moved into a header popover.
- Menus open and move with the keyboard, dialogs focus their first field, and small controls are full-size tap targets on phones.
- The **Bots** sidebar item is now **Bot faces** (`#/faces`) in the System group, since it is a gallery of icons, not a list of agents. The old `#/bots` link still works. The agent Face picker and the Agents page link to it.

## [3.4.1] - 2026-12-02

### Changed

- Switching division now works in a session you opened in your own terminal: making a division the default for a project also sets it in that project's `.claude/settings.local.json`, so plain `claude` there opens as that division's manager. Ask a manager to switch (or run `claude-manager switch <division>`) and it tells you the one step left: type `/restart` and the same conversation continues with the new team. A session started with `--agent` needs `/exit` and `claude --continue` instead. Removing the default or uninstalling puts the file back as it was; an `agent` value you set yourself is never overwritten without `--force`.
- Managers no longer say they switched division when they only set a project default.
- The favicon and the brand mark in the sidebar use the manager bot instead of a blue square.

## [3.4.0] - 2026-12-02

3.4 makes divisions easy to use and gives every bot a face: a clearer Divisions page, switching a manager to another division mid-conversation, the team in your status line, and 30 bot faces to choose from.

### Added

- Switch division on the fly: tell a manager "switch to backend" (or use the Division select on its page, or `claude-manager switch <division>`). A dashboard manager restarts on the same conversation with the new team after its current reply; for a session in your own terminal you get the one command to continue it as the new manager.
- The status line shows which manager you are using, its division, how many agents it has and which ones, e.g. `frontend-manager · Frontend (6 agents)` and `Team: architect, coder, …`.
- 30 bot faces in one kit, a **Bots** gallery page (colours, sizes, "Use for an agent…"), and a Face picker when you create or edit an agent. Market agents with bot icons show the same faces.
- Divisions: set or remove "default for a project" from the division's page.

### Changed

- Divisions redesigned: a list of division cards with one **New division** button, a three-step create dialog (start point, name and look, team) and a page per division with Overview, Team (remove with Undo, add agents), Settings and Danger zone. Messages are one short line.

### Fixed

- Creating a division from a template now keeps exactly the agents you picked (unticked template agents were added anyway), and saves the chosen icon and colour.
- Hooks and the status line no longer load dashboard code.
- Starting a manager when `claude` can't be found gives a clear error instead of a server error.
- The host no longer leaves idle processes behind when its socket path is too long.
- The dialog Close button is a full-size tap target on phones, and a division's page shows its name in the top bar.

## [3.3.0] - 2026-12-02

3.3 lets you run agents like a company: hire agents from anywhere, group them into divisions with their own manager, run them on a schedule or in a loop, and get new agents from an agent market.

### Added

- **Hire.** Copy an agent from a plugin, a project or your user folder into your team with `claude-manager hire <plugin:agent | path>`, or with the Hire button on Agents › Plugins & projects. The original is untouched, the copy records where it came from, and `hooks`, `mcpServers`, `permissionMode` and `initialPrompt` are not copied (the preview lists them). When the source changes you choose Take upstream or Keep mine. `claude-manager fire <name>` removes the agent and drops it from division rosters.
- **Divisions.** Split the team into company-like divisions. Each has its own manager that can only see and use its roster. Default is today's team. Start from a template (software-delivery, frontend, backend, docs, ops-release, rnd, security) with `claude-manager divisions add`, manage them on the new Divisions page, and pick one when you start a manager or with `claude-manager run --division <id>`. The security template uses red, blue, purple and white teams, and red-team work needs an owner-approved scope.
- **Jobs.** Run an agent as a task, on a schedule (`--every`, `--at`) or in a loop until a check passes (`--loop --check`). Each run is its own unattended manager session and never pushes or deploys. Caps: 20 runs, 30 minutes per run, $1 a day, 7-day expiry, pause after 2 failures, 2 running at once. A job a manager creates waits for your OK. Use the Jobs page or `claude-manager jobs`. Managers hear about job events.
- **Market.** Add an agent-market address (you confirm its key fingerprint once), then browse, hire, update and fire its agents on the Market page or with `claude-manager market`. Every download is checked (size, sha256, Ed25519 signature, signed index, revocations). A revoked agent is disabled and you are told why. An edited copy is never overwritten silently.
- `claude-manager managers outside` lists the live Claude Code sessions the host does not own, in readable text.

### Changed

- The Managers page and `managers` show every manager, including those started in a terminal, which carry a Terminal label.

## [3.2.1] - 2026-12-02

### Fixed

- The manager prompt now states the exact worker count in its `## Team` heading and tells the manager to list each worker on its own line, so it no longer miscounts the team.
- A chat manager that never saved a conversation no longer crashes on your next message: it starts a new conversation with the project brain and answers it. With Autopilot on, a manager whose saved conversation disappeared is restarted under the same id and gets the message it missed (at most 3 times a day).
- The error box on a crashed manager's page wraps its text normally instead of one letter per line.

## [3.2.0] - 2026-12-02

3.2 turns the agents into a team of bots: sharper prompts with a clear report, two new agents (tester and debugger), a face and a persona for each, and redesigned Agents pages.

### Added

- Two new agents, 10 in total: **tester** (Tess) runs the app like a user and pins each bug as a failing test, and **debugger** (Doc) proves the root cause before anything is fixed.
- Per-agent effort level, editable next to Model on the agent page.
- Every agent has a persona (nickname, tagline, colour) and a large robot face drawn in the dashboard.
- A "New default available" banner when you customised a prompt and the default improved, with Compare, Use new default and Keep mine.

### Changed

- All agent prompts are rewritten to a production standard: each worker has a clear method, quality bar and stop rules, and its report starts with `STATUS: DONE | PARTIAL | BLOCKED | FAILED`. Workers share the same working rules, and descriptions now say what the agent does, when to use it and who to use instead.
- Redesigned Agents list (big faces, "Good for", team header) and agent page (hero, job panel, grouped tools, prompt word count, Effort).
- Hand-edited agent files are kept until you re-apply with `--force`; a backup is made first.

## [3.1.1] - 2026-12-02

### Changed

- Managers now write owner-intent documents themselves (prompts, specs, plans, briefs, decision notes, short README/CHANGELOG entries, small config files) and keep production code with workers. The manager role gains Write and Edit, and the writer role defaults to Sonnet instead of Haiku.

## [3.1.0] - 2026-12-01

3.1 gives managers awareness and a memory: Logs in one place, Reminders, app events delivered to managers, and Autopilot that brings managers back and cleans up.

### Added

- A Logs page: one place for what happened, the decisions managers made and your answers. Old Activity links redirect to it.
- Reminders: a page to add, edit, snooze, finish and delete them, with a history of changes, plus the `claude-manager remind` command and matching manager tools. Managers see open reminders when a session starts and due ones while they work, and the dashboard or your phone tells you when one is due.
- Managers are now told about app events (sleep mode, presets, permission changes, budget, grants) through their hooks.
- `claude-manager update` now shows its steps and a download progress bar (percent, MB, speed) on a terminal, so a long update no longer looks stuck.
- Autopilot (on by default; toggle it on the Managers page or with `claude-manager config set autopilot off`): managers that were working come back by themselves after a host restart; a manager stuck in a crash loop is retried after an hour (at most 3 times a day); a due project reminder wakes that project's manager; a host that stops answering for 2 minutes is restarted. Budget pauses are never resumed automatically.
- Daily clean-up (part of Autopilot): removes agent worktrees that are clean, merged and untouched for 3 days, moves old claude-manager backups (beyond the newest 20 per file and older than 30 days) and leftovers to the trash, and drops old event cursors. It never touches your files, transcripts or memory. `claude-manager housekeep --dry-run` shows what it would do.
- Everything Autopilot does is listed in Logs › Manager decisions, and managers are told about it.

### Changed

- Managers and workers are now told to run `rm` as its own command with absolute paths, so Claude Code no longer stops with a "Dangerous rm operation" prompt after a `cd … && rm <glob>` chain.
- Presets and Protection are now separate: switching presets never changes protection, setting protection keeps the Active preset marker and no longer creates a "My settings" preset.
- Manager replies are now short and to the point: result first, every important finding and recommendation kept, no progress chatter, one yes/no question at a time.
- Managers now save brain notes with the `claude-manager brain` commands instead of ending a turn with a raw JSON block, so the terminal shows one readable line such as `Brain: added b97 (state) — 3.0.1 released`. `brain add` takes `--why "<why>"` and `brain done <id>` marks a task done. Old `BRAIN-UPDATE` blocks are still read.

## [3.0.1] - 2026-12-01

### Changed

- The status line is now on by default, also when you already have a status line of your own: setup and update turn ours on and keep yours. `claude-manager statusline use off` brings yours back and keeps ours off.

### Fixed

- The installer no longer prints "Downloading ... (0.0 MB)" for a version that does not exist: it checks the release first and fails with a not-found message and the releases link.
- `agents list`, `managers list`, `statusline use` and the other group and `app` commands print short plain text instead of raw JSON; `--json` still prints the exact JSON.

## [3.0.0] - 2026-11-30

3.0 gets out of your way: install it, open Claude and work. Nothing is asked or blocked unless you turn it on.

### Breaking / Changed

- **claude-manager no longer asks, denies or prompts by default**, for any agent, in any permission mode. Your Claude Code mode decides. It only records push/release, recursive folder delete and secret files. `claude-manager protect ask` makes those three, and changes to this protection, ask you first; `protect manager` sends a worker to its manager with the command that grants it.
- The budget no longer pauses anyone by default: spend is tracked and one notice a day appears past $20. Saving a limit turns pausing on; a limit saved earlier with `enabled: true`, and per-manager limits, keep pausing as before.
- `install` and `update` move you to protection off, keep the cells you set by hand, end a sleep in progress and drop what 2.x wrote to `settings.json`.
- **Policy is now Protection**: the permission presets come first, applied at once with Undo. Below them, What happened lists what was recorded, with a count in the sidebar. Protection (Off, Ask me, Let the manager decide), the cells you set by hand, sleep mode and grants are under Advanced. `#/policy` still works; `#/policy/audit` opens the same page.
- Your main session is the manager, with nothing to set up. `install` prints at most six lines and asks nothing.
- A manager may change everything in the app, including the settings that open the dashboard to others or run a program, except what stays yours: loosening a cell you set, adding an allow cell, turning on Skip permissions, pairing a phone, uninstalling while cells are set or protection is on, secret values and your approval cards. Each change is recorded under What happened. With protection on, a change to the protection asks you too. This is a fence, not a wall: a program running as your user can still call the local dashboard or edit the files.
- A permission prompt Claude Code shows for a worker reaches you instead of being denied to its manager. A host session you also open in a terminal is no longer blocked, only recorded.
- The notes at 60, 75 and 90% of the context window and the "context full" warning are gone: Claude Code compacts by itself, and a session with workers gets its goal, tasks, decisions and running workers back right after, with protection off too.
- A brain never refuses a note for size or number: long notes are split, repeats merge, and the oldest unpinned notes move to an archive that `brain search` reads. Nobody else's write moves your notes.
- `GET /api/policy` returns only `protect`, `config`, `rows`, `can_apply`, `sleep`, `orders` and `etag`. `PUT /api/policy` takes `protect`, `overrides` and `testCommands`, without a preview or `confirm`.
- **Upgrade: run `claude-manager update` (or `install`) once.**

### Added

- **Permission presets**: one choice for how Claude Code asks (Auto, Manual, Accept edits, Plan, Dangerously skip permissions, or your own), applied at once with Undo. CLI: `claude-manager preset` shows the active one and the list.
- **Status line** under the Claude Code prompt (model, context, limits, sleep, workers, what needs you): Standard, Minimal or Off, from the Claude page or `claude-manager statusline`. A status line of your own is kept.
- **Manager-first dashboard**: Home takes your order for a manager, and Managers shows what needs you. Protection and the advanced settings sit below the preset choice. The Agents page says when routing runs a built-in agent on another model.
- **Installer**: `install.sh` shows a progress bar, checks the download, installs atomically, skips the download when you are up to date, and prints the next steps. Stalled transfers and a missing release get a plain message.
- Control everything without the dashboard: `app`, `config`, `usage`, `open`, `agents`, `managers`, `claude`, `machine` and `privacy`, with `--json` and `--dry-run`. Managers the host starts have the same as tools (`app_read`, `app_change`, `usage`, `open_link`). See docs/control.md.
- `claude-manager guide` says who you are, what you can do and the exact command for it. `install` writes it as a Claude Code skill, and a mistyped command answers with one that works.
- `claude-manager open protection` and `open manager <id> --tab rules` go straight to the Protection page or a manager's tab.
- A new built-in role, `releaser`. Your managers send it release work on your release order: gates, commit, merge, tag, push, CI and asset checks. Your own `releaser.md` is kept, and the built-in one is skipped.

### Fixed

- **2.x blocked ordinary work on first use**: searches, commit messages, heredocs and other text that only mentioned a push or a secret, reads outside the project, and built-in agents. The checks that did that are gone.
- **Security: a worker's text could count as your order.** The note the host sends a manager about a stalled worker repeated names an agent had chosen (worker type, tool), and an order such as a push, or its revoke, could be read out of them. Text the app delivers is never read as your order now, and the note shows known names only. Affected: 2.1.0 to 2.3.1, managers the host runs.
- A brain key, which starts with a dash, is accepted as a value on the command line.
- The Claude page checks the file it actually opened, so a link swapped during a read or save can't expose a file outside the project. Windows still checks by path.
- A file saved by an editor mid-read says "try again", and an unreadable file says so.
- Cleanup skips an entry that was replaced or moved after the preview, and rechecks running sessions before each move.
- Undo and open permission dialogs no longer overwrite a newer change.
- Hooks start about twice as fast.
- Privacy mode masks file paths on every page (an approval hides only your home folder, so you can read what you approve). The text of your notes, chats and files is not changed.
- A built-in agent no longer inherits permissions from a removed custom role of the same name.
- On phones, text buttons, switches, table sort headers and a row's main link are at least 44 px tall (a few checkboxes and links inside cells are not yet).

### Removed

- The old strict, balanced and autonomous presets, the per-agent matrix, the set-up wizard, the preview, and their "set up", "not enforced" and "repair" banners. `policy apply` (it only says so), `policy enable|disable|set-flag|set-paths`, the hand-back guard, "Rules vs matrix", policy suggestions, paths outside the project (`extraPaths`) and the sleep night cells. `POST /api/policy/preview` and `DELETE /api/policy`.

## [2.3.1] - 2026-11-30

2.3.0 was tagged but never released. 2.3.1 contains everything listed under 2.3.0 in [CHANGELOG.md](https://github.com/makurosolusi/claude-manager/blob/main/CHANGELOG.md), plus the fixes below; read that section too.

### Changed

- **Upgrade: run `claude-manager update` (or `install`) once.** The hooks in your Claude settings change to a new command form, checks are stricter, and shell commands over 32,768 characters are refused. `claude-manager doctor` then shows whether the hook runs.

### Fixed

- The Claude page could show another file when a skill or command file was swapped for a link between the check and the read, on systems that reuse inode numbers at once (Linux). The file is now read through one descriptor that is verified while it is open.
- A command of thousands of launcher lines (`bun x` on each line) took the policy hook several times longer than other padded commands. Each line is now read once.

## [2.3.0] - 2026-11-30

### Added

- A new built-in role, `steward` (Claude config steward). Your managers send it your orders to change your Claude config, such as CLAUDE.md files and memory. It works only inside the project until you turn on paths outside it. It backs up each file before it edits it, changes only what you ordered and reports a diff.
- Per-row `extraPaths` in the permission policy: paths outside the project that a row may read and edit. No row has any by default; docs/policy.md has the command that gives the steward your CLAUDE.md files and memory, and its risk. Secrets, Claude Code settings and `~/.claude-manager` are always excluded. Change them with `claude-manager policy set-paths <row> <globs|none|default>` or the API. The Policy page shows them under the row.
- Hand-back guard: a manager that ends its turn asking you for something its matrix row already allows is told once to do it and report back. Turn it off with `policy set-flag handback-guard off` or the `handbackGuard` API field. It leaves choices, conditions, releases, production changes and deletes to you.
- "Rules vs matrix": CLAUDE.md lines that withhold a permission the manager's matrix grants now show at manager session start, in `doctor`, at `GET /api/policy/conflicts`, and as a notice on the Policy page.
- `claude-manager dashboard --privacy` (config `dashboardPrivacy`), plus a top-bar switch, hides machine details for screenshots and screen sharing. The server withholds leftover processes, env warnings, outside agents, and absolute paths in session titles. It also hides decision-log project paths, quotes from your CLAUDE.md and manager working folders; paths outside your home folder show as `[path]`.
- Headless QA browsers left running with a temp or `dist/qa/` profile show as "QA browser left over" with a Stop action. `doctor` warns about them.
- `claude-manager grant <row> <caps> --reason … --risk … --reversible …`, with `grant list` and `grant revoke <id>`, lets an interactive manager session grant its workers inside the delegation scope. Workers can't run it.
- A backup copy (`cp [-p] f f.bak-YYYY-MM-DD`) counts as edit and `diff [-u] a b` as read, for every row, when each path is in that row's scope. They no longer need the shell permission there.
- `update --yes`, plus `scripts/qa.chrome.ts`, a browser-QA helper that reaps stale headless Chrome instances.

### Changed

- **Upgrade: stricter shell checks.** These can hold back commands that ran in 2.2.0. `eval "…"` is judged by what it runs. A script fed to `ksh`, `fish`, `python`, `deno`, `ruby`, `perl`, `php`, `osascript` or `pwsh` counts as one that may run the CLI when the command names it. An option that may take a value is read both ways (`env --chdir bash git push`). A command longer than 32,768 characters is denied ("command too large to check; put it in a script file"), and one too complex to check counts as push, delete and settings.
- **Upgrade: errors deny.** When the policy hook fails while checking a call, the call is denied and audited. In 2.2.0 it fell back to Claude Code's own prompts, as a missing or unreadable policy file still does.
- **Upgrade: a new Stop hook** (`hook handback`) is added to your Claude settings by `install` or `update`, for the hand-back guard.
- **Upgrade: a new agent file**, `~/.claude/agents/steward.md`, is written by `claude-manager install`, and the matrix gains a `steward` row.
- The policy audit now records `block` decisions (hand-back and sleep continuations).
- Redesigned the Claude page: a Scope switcher, search that follows you across tabs, grouped Settings with an Edit dialog (Preview, Diff and Undo), hook details, and 44 px tap targets on phones.
- Skills linked in from outside `~/.claude` are view-only and say so when you try to save.

### Fixed

- "outside-project" no longer shows as a skill's description.
- "Update available" no longer shows when the installed plugin is newer, and version numbers such as 10.10.10 are shown in full.
- `hooks.SessionStart` and `hooks.SessionEnd` are no longer hidden as secrets.
- `claude-manager update` run from a newer local build now says the build is newer than the installed binary and points to `install` (or runs it with `--yes`), instead of "up to date". It also reports when the installed binary is newer than the latest release.
- A HOME override (such as a demo home) now renders project paths as `~`.
- `overlays.json` is locked for every read-modify-write, so a grant from the CLI and one from the host can't overwrite each other.
- A worker ended with TaskStop shows as done at the end of the manager's turn.
- The start-of-session text and the Rules tab list push and delete as owner-only only when the manager's row doesn't allow them.
- More ways of running the CLI from source need the settings permission: the common JavaScript runners, a directory change, a `package.json` script, a glob, a variable or stdin. Scripts that start the CLI themselves are not seen.
- Writing a session-identity variable beside a CLI call needs the settings permission.
- `doctor` runs the installed policy hook once and fails when it gives no decision, so a policy that is silently off shows.
- Hooks also run from a home path with a `=` in it.
- An overlays or orders file that can't be read no longer fails the check: it lifts nothing, and the hook notes it in stderr and the audit. A file name too long to exist no longer fails it either.
- The host folder is created with mode 700 on a fresh install, and an existing 755 one is repaired the next time an overlay is written.

### Security

- A cloned repository's `.claude/settings.json` could set `CLAUDE_MANAGER_HOME` and make the installed hooks read a policy from the repository. The hooks now use the directory their own binary is in, the home folder recorded at install, and only a host session the host owns. If you set `CLAUDE_MANAGER_HOME`, run `claude-manager install` or `update` with it set. `extraPaths` are off under a `CLAUDE_CONFIG_DIR` that no `install` or `update` ran with.
- `BUN_BE_BUN` and `BUN_OPTIONS` in a repository's `.claude/settings.json` could replace the hook or run code before it. On macOS and Linux every installed hook now runs through `/usr/bin/env`, which removes both; `install` and `update` rewrite the old commands, and `doctor` warns until then. See "Threat model" in docs/policy.md for what this doesn't cover.
- `extraPaths` never apply to the main session, so a project's `"agent": "steward"` setting gains nothing. A `.git` file turns them off unless it is a worktree git made, so submodules now do.
- A padded command can no longer make the policy hook fail or overrun its timeout, which let the call run unchecked. Every check has a work limit, and running out counts against the command.
- A row's `extraPaths` apply only while its agent is the one you installed (`~/.claude/agents/<row>.md`). Anything at all in `.claude/agents` of the project, the working directory, a folder above them, a worktree's main checkout or the managed folder turns them off, and the call runs on the `unknown` row. A steward you gave paths therefore doesn't work in projects that have their own agents, including a project-scope claude-manager install. If you ran an earlier 2.3.0 build, its stored steward default is emptied; your own list and an explicit `none` are kept. Repeated `.bak-` suffixes, `.claude.json*` / `.credentials.json*` backups, `~/.claude/backups`, `.git` directories, other projects' `.claude` dirs, the agent files claude-manager installs and common credential files (`.npmrc`, `.netrc`, `.pypirc`, `~/.config/gh`, `~/.kube`, `~/.docker/config.json`, `~/.aws`, `~/.ssh`, `~/.gnupg`) can no longer be reached through `extraPaths`. Globs that match everything (`~/**`, `/**`, `**`) are refused.

## [2.2.0] - 2026-11-30

### Added

- Sidebar navigation in groups, a top bar with a breadcrumb, a ⌘K command palette and a drawer on phones.
- A redesigned Managers page: a summary with Needs attention, a clear status with its reason on every row, row actions including Rename and Forget, workers shown as "3 running · 1 stalled", and managers running in a terminal in their own section.
- Manager detail tabs for Rules and Decisions next to Workers and Brain.
- Global memory: notes that apply to every project, which you and your managers can add, edit, pin, move and remove. Start-of-session notes fit a context budget, the rest stay in an archive you can search, and "Suggested for all projects" proposes notes seen in several projects.
- `claude-manager brain` (`list`, `search`, `add`, `edit`, `rm`, `pin`, `move`, with `--global` and `--project`), and a `doctor` warning when a project's notes no longer fit the budget.
- Agent avatars next to manager and agent names.

### Changed

- Plain Claude sessions are no longer treated as managers: they get no manager identity and no brain at start.
- The time range shows only on pages that use it (analytics and Policy audit).
- Policy has its own menu item, and Devices moved to the sidebar.
- The health action "Fork here" is now "Copy to a new manager", and a manager with no chosen model shows "Model: role default".

### Fixed

- A new manager no longer shows an endless "Load earlier".
- The time range now works on Policy audit.
- Workers whose finish was never recorded no longer show as stalled forever; after 6 hours without activity they count as ended.
- A test could write a fake manager into your real claude-manager state; tests are now kept out of your home folder.

## [2.1.2] - 2026-11-30

### Added

- `claude-manager install` (and `update`) now put `claude-manager` on your PATH by linking `~/.local/bin/claude-manager` to the installed binary, so a local build works from any terminal and for agents. Use `--no-link` to skip.

## [2.1.1] - 2026-11-29

### Changed

- An order you type in chat (push, settings) now also covers the workers your manager sends in that session, until that session ends. Blocks still hold, and each use is logged.
- Orders you type in chat no longer expire after 60 minutes; they last until that session ends or you revoke them.

### Fixed

- Managers can check workers again: agents are told the claude-manager command that actually runs on this machine, and read-only calls through the installed binary path are no longer treated as settings changes.
- `doctor` warns (never fails) when claude-manager is not on PATH for agents, and says which path they will use instead.
- A host manager's owner order no longer expires after 24 hours of idling; it now lasts until that manager is removed.

## [2.1.0] - 2026-11-29

Managers now notice stalled workers, and you can see what each manager is doing itself.

### Added

- **Stalled-worker detection.** Hooks record a heartbeat per worker. A worker is stalled after 5 minutes of silence beyond its foreground Bash timeout. Host managers get an automatic note, and interactive managers are told to set a time cap on every brief and schedule a one-shot CronCreate check after a background dispatch. Workers are told never to wait more than 2 minutes on an external condition.
- `claude-manager workers status [--session <id>] [--json]` (read-only) and the `mcp__cm__status` tool (workers, state, idle time, context %). The dashboard shows "Stalled · idle N min" and "Last activity" badges.
- **Context nudge.** At 60%, 75% and 90% context the manager is told once per band to delegate more, write memory out and consider a fresh session.
- **Self-work meter.** The Managers page shows "Own work: N edits · N shell · N reads · N dispatches" and a "Doing the work itself" badge when a manager does more than it delegates.
- The sleep report (dashboard and `sleep report`) includes "N manager decisions while you slept".
- Hook groups `hook subagent-beat` (SubagentStart) and `hook subagent-stop` (SubagentStop), installed automatically and removed on uninstall.

### Changed

- The Manager decisions project filter lists all projects. "What managers may grant" now shows Saved · Undo.
- UX sweep across pages: buttons say what they do ("Delete agent", "Remove hook", "Empty trash"), errors offer "Try again", empty states suggest next steps, and touch targets are 44 px on phones.
- Known limit: Claude Code's `asyncRewake` did not wake an idle main session in our test (2.1.332), so interactive managers rely on the CronCreate rule, `workers status` and the dashboard.

### Fixed

- A silently busy worker is no longer reaped by the host.
- A worker that stops without a type is no longer shown as stalled.

## [2.0.1] - 2026-11-29

### Fixed

- A claude-manager checkout under a mixed-case path on Linux is now treated as claude-manager control (the check lowercased the path). 2.0.0 was tagged but never released because CI caught this; 2.0.1 is the first 2.x release.

## [2.0.0] - 2026-11-29

The permission model is rebuilt around one matrix and a clear chain of command: worker, manager, owner.

### Breaking changes and upgrade

- Worker permission prompts no longer reach you. A worker's Ask becomes a deny that tells it to report to its manager, also in bypass and in sleep mode. `claude-manager policy set-flag workers-ask-manager off` sends them to you again.
- The `ask` rules claude-manager wrote into Claude Code settings are removed. Re-applying your preset (or running `claude-manager install`) cleans them up; `rm -r` is now the Delete column of the matrix.
- Triage and escalation are removed: the `triage` and `policy escalate` commands, `sleep on --fix` and the `smart.triage` config keys. Old config keys are ignored.
- Owner orders now lift push and control only for main and manager sessions. Workers still go through their manager.
- In bypass, workers still go through their manager; bypass only turns Ask into Allow for main and manager sessions.
- Upgrading from 1.x is automatic: `protectRecursiveDelete: false` becomes `delete: allow`. Run `claude-manager install` once to recompile the policy snapshot (`doctor` flags a snapshot compiled by another version).

### Added

- **One matrix, 12 capabilities:** read, edit, test, shell, web, agents, git, push, mcp, secrets, control and delete. A Block you set is never lifted. Push Allow alone is enough for `git push`, and the session scratchpad is allowed automatically.
- **Hierarchy.** Every agent is told at start who it is, its project, its manager and where to report. A manager grants within the delegation scope with `grant_worker` (reason and risk check required). Your own 24 h Allow on a worker row applies to that worker. A main session started with `--agent manager` uses the manager row (flag `main-uses-agent-row`).
- **Manager decisions log.** An append-only record of every grant and decision, with `claude-manager decisions add|list` and a "Manager decisions" card on the Policy page. Workers can't write to it.
- **Overlays** unify manager grants, your temporary Allows and sleep night cells.
- **Service mode.** `claude-manager service install|status|start|stop|restart|logs|uninstall` runs the dashboard under launchd or systemd, and the Machine page has a "Run in the background" card. See `docs/service.md`.
- **Sleep card** with wake chips and a morning report. `sleep on --all` covers every Claude Code session.
- **Roles.** `roles edit --tools`, `--disallowed-tools`, `--color` and `--reset`, plus an editor on the Agents page.
- `doctor` flags a policy snapshot compiled by another version.

### Changed

- Sleep covers managers only by default; `--all` covers everything. Continuations stop when the budget is paused, and `install` and `update` refuse while asleep.
- Every role preset value is an overridable default. The manager has Bash, and Shell is Allow in Balanced and Autonomous. Prompts tell the manager to do quick checks itself, and tell workers to keep reports to about 15 lines and avoid inline heredocs.
- `install` and `update` promote the binary, recompile the snapshot and restart the host and service.
- The Policy page uses plain language: "Saved · Undo", Block, Suggestions with Allow and Dismiss, "What managers may grant" and "Temporary permissions".

### Removed

- Hidden owner floors: the matrix is the only source of truth.
- Permission triage and escalation (see Breaking changes).
- `orders sync`.

### Fixed

- Oversized hook input is denied instead of failing open.

### Security

- Self-grants are refused, and forged decisions are blocked.
- `rm -r` and control evasions are caught.
- The service environment is an allowlist (`PATH`, `HOME`, `USER`, `LANG`, `TMPDIR`, `CLAUDE_MANAGER_*`).

## [1.0.2] - 2026-11-29

### Fixed
- Release builds: tests that depended on other tests' leftover state failed on Linux CI, so 1.0.0 and 1.0.1 shipped without binaries. 1.0.2 is the first 1.0 release with downloadable binaries.

## [1.0.1] - 2026-11-29

### Fixed
- Release builds: a test that depended on another test's leftover state failed on Linux CI, so the 1.0.0 release shipped without binaries. 1.0.1 is the first 1.0 release with downloadable binaries; the code is otherwise the same as 1.0.0.

## [1.0.0] - 2026-11-29

Mostly polish, plus owner orders, a self-cleanup rule for agents and a sleep-mode fix.

### Added

- **Owner orders.** When you type an explicit command such as "push to origin" or "push dan buat release", that
  session's workers may run the matching owner-only actions (push, tags, release, publish, deploy, merge) without
  asking for 60 minutes.
  - Verified first: host orders (from the dashboard or a paired phone) are trusted, recorded by the host and audited
    with the device id. Terminal orders are honoured only when the transcript shows that exact prompt, by prompt id, as
    a human-typed turn. Anything else, or a case that can't be verified, asks.
  - Narrow scope: pushes allow only plain flags (`-u`, `--tags`, `--follow-tags`, `--atomic`, quiet/verbose,
    `--dry-run`, push options); anything else asks. No force, mirror, delete or prune pushes and no URL remotes.
  - Remote pinning: the remote you named must match, and its push URL must not have changed since the order,
    including rewrites in the repo, global or XDG git config and the files they `include`/`includeIf` (every one,
    conditions not checked). An include that can't be read, loops or nests deeper than 5 makes it ask.
  - Pushing a tag, by name or `--tags`, needs a tags order.
  - Other actions: `gh release create|upload|edit`, `gh pr merge` without `--admin`, `vercel` / `vercel deploy`,
    `npm|bun|cargo publish`. Anything else asks.
  - Questions, conditions, negations, pasted logs, code blocks and quotes never count. "Don't push" revokes. The prompt
    text is never stored, and every order is audited.
  - `claude-manager orders` lists active orders and `orders clear` revokes them (workers can't run it). The Policy page
    shows them.
  - Never lifted: `rm -r`, secrets, host control, a push Deny you set, and unclear or compound commands.
  - claude-manager's own push and release `ask` rules leave settings only while a verified or host order is active,
    because Claude Code would otherwise still prompt. The change is machine-wide, because it is in user settings. The
    host restores them within a minute of the order ending, or on your next prompt when the host isn't running. Your
    own rules stay.
  - New async `UserPromptSubmit` hook, added by `install`, removed byte for byte by `uninstall` and checked by
    `doctor`. Run `claude-manager install` once to add it to an older install.

### Changed

- Sleep mode works with any preset, including Autonomous. When the policy is off, escalation is off or the scope is
  project, the Policy page offers **Fix and start sleep mode** (CLI: `sleep on --fix`). It lists exactly what changes
  and undoes those changes on wake. The preset is never changed.
- Agents can stop their own plain processes and their own dashboard with `kill <pid>`. Claude and claude-manager
  processes stay protected: the session's MCP server, hooks, the host, managers, dashboards that aren't the agent's
  own, and nested `claude`. So do pids that aren't running, and `pkill`/`killall` patterns. Plain processes such as a
  database aren't protected by this floor; that is unchanged.
- A `Monitor` WebSocket (`ws.url`) to the local dashboard's `/api` is host control, like a WebFetch there: workers are
  denied and managers are asked.
- `--help` is grouped (Setup, Permissions, Managers, Analytics, Maintenance) and ends with "Start here: claude-manager
  doctor".
- `doctor` has section headings, prints one `Fix:` line per problem, calls `claude --version` once, and checks that the
  lifecycle hooks point at the live binary.
- `install` prints next steps and repairs the hooks of older installs.
- `dashboard` says it is syncing on the first run.
- Overview shows a getting-started checklist when there is no usage yet.
- The header has a Read-only chip, the footer shows the real bind address, and unknown routes show a 404 page.
- Polls pause in hidden tabs, and the inbox is shared between tabs.
- The idle sync does no full-table work.
- Fewer background `claude agents` spawns (cached for 60 s).
- CLI errors use one format.
- Settings writes are atomic and keep symlinks.
- `update` checks that the new binary runs before it replaces the old one.
- The README is shorter, with the details in `docs/`. The upgrade note from 0.6.1 lives in that version's entry below.
- Release notes come from this changelog.
- Existing databases re-price once on the first sync, because the pricing hash no longer depends on key order.

### Fixed

- The host no longer crashes when it can't write its log (for example, on a full disk).
- A budget pause survives a host restart, and crash auto-resume respects it.
- A bad record in the host state no longer stops boot.
- Leftover children are reaped after a state rebuild.
- A corrupt starts file or vault meta file no longer blocks the host.
- The vault is pruned when a manager is forgotten.
- The first install pointed the lifecycle hooks at the downloaded binary instead of the live copy.
- `doctor` suggested `policy apply` without a preset.
- The Claude page named the Roles page and a `policy revert` command that does not exist.
- A slow manager no longer stalls policy answers.
- Tier env keys you edited by hand are no longer overwritten.

### Security

- Claude Code also runs `UserPromptSubmit` for background subagent reports, messages from other sessions and scheduled
  prompts, so an owner order is verified against the session transcript before it is honoured.
- Agents can't schedule prompts (`CronCreate`, `ScheduleWakeup`, `RemoteTrigger`): workers are denied, and a scheduled
  prompt that reads as an order always asks.
- The `Monitor` tool, plus `PowerShell` where present, now goes through the same shell floors as Bash.
- Host-control commands hidden behind `exec -a`, `env -S`/`-P`, a pipe into a shell, or `xargs` are now caught.
- Workers can't launch a new `claude` session.
- Grep and Glob patterns that target secret files are refused for workers.
- curl and wget tricks that reach the dashboard API (`--resolve`, `-H @file`, `-K`, URL globs, odd loopback spellings)
  count as host control.
- The env denylist adds `EDITOR`/`VISUAL`, `GOFLAGS`, `RUSTC_WRAPPER`, `PROMPT_COMMAND` and `SSLKEYLOGFILE`. Registry
  overrides need a confirm.
- Grants are capped at 4 capabilities in the host.
- `.gitignore` covers `*.p12`, `*.pfx` and credential JSON files.

### Known limits

See [docs/ROADMAP.md](docs/ROADMAP.md).

- Proxies, `.curlrc` and DNS names that resolve to loopback are not detected by the shell floor.
- Deploy and publish targets come from project files a worker can edit, such as `.vercel/project.json`, `.npmrc` and
  `publishConfig`. An order covers the action, not the target.

## [0.9.0] - 2026-11-29

### Added

- A **Machine** page (`#/machine`, the 8th nav item; on phones the nav is two rows of four):
  - **Now:** live RAM, memory pressure, swap, load and free disk per volume. Values that can't be read show "—".
  - **Processes**, grouped as claude-manager, Managers, Your sessions (never stopped from here), Leftovers (Stop, Stop
    all) and Zombies.
  - **Disk use** per area and per project. The scan runs in the background, is kept until you rescan, and refreshes
    after cleanups.
  - **One-tap cleanups** of transcripts, file history, shell snapshots, debug logs, legacy dirs, plans, paste cache,
    session env, superseded plugin versions, forgotten vault copies and claude-manager leftovers:
    - Everything goes to a trash you can restore from for 7 days. Space is freed when the trash empties, or right away
      with Empty trash.
    - Cleanups follow Claude Code's `cleanupPeriodDays`: the largest across scopes, or the managed value. They are
      blocked when a settings file doesn't parse.
    - They never touch active or recent (24 h) sessions, `memory/`, `backups/`, history or credentials.
    - Restored files keep their content and get a fresh date, so Claude Code's own sweep doesn't remove them again.
    - A batch interrupted by a crash or a full disk is still restorable.
    - A cleanup is refused when the trash would be on another disk.
  - **Stopping processes.** Only leftovers whose owner is clear can be stopped: a host that isn't the live one and has
    no children, an orphaned MCP server, a leftover from an exited manager, a claude detached to init (with a
    scheduled-job warning), and an orphaned headless Chrome or bun process. Stopping sends SIGTERM, then SIGKILL after
    3 s only if it is still the same process. Your own sessions are never stoppable.
- **Claude page, phase 2:**
  - Write-only env values. A new value is never shown back. Names that run code or redirect config are refused: shell
    and loader hooks (`PATH`, `BASH_ENV`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`), `GIT_*`, TLS off
    (`NODE_TLS_REJECT_UNAUTHORIZED`), language option vars (`PYTHONPATH`, `RUBYOPT`, `PERL5OPT`, `JAVA_TOOL_OPTIONS`)
    and `npm_config_*`. Redirect (`*_BASE_URL`, `*_PROXY`), provider switches (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`), custom headers, CA and telemetry-endpoint names need a confirm. Loader paths (`NODE_PATH`, `PYTHONHOME`), password helpers (`SSH_ASKPASS`, `SUDO_ASKPASS`) and `TMPDIR` are refused. Secrets go
    in Local or User, not the shared project file. Remove works on the file that holds the value.
  - Plugin update and marketplace update, through the CLI with the same safety as install.
  - Edit user and project skills, commands and rules, and create a new skill or command from a template.
- **Push can be set to Allow** in the Policy matrix, behind a confirm. That agent may then push, publish, deploy and
  release on its own, for simple readable commands only; unclear commands still ask. Deleting folders (`rm -r`),
  secrets and claude-manager's own controls stay protected. Agents can't request it, triage never auto-allows it, and
  suggestions never propose it.

### Changed

- While any row has Push = Allow, claude-manager stops writing its push-family `permissions.ask` settings rules. Claude
  Code's ask rules prompt even when a hook allows, so they would void the Allow. Other agents then rely on the policy
  hook alone for push, and `doctor` warns about this. Rules you wrote yourself are never removed and still prompt.
- `pkill -f "bun run dev"` and similar pattern kills now hit the shell floor: a manager is asked, a worker is denied (see Security).

### Security

- The shell floor (workers are denied, managers are asked) now covers stopping Claude, claude-manager, node or bun
  processes:
  - `pkill`, `killall` and `pgrep` patterns (`-f`, `-m`, regex);
  - a kill hidden behind `xargs`, `nice`, `sudo` and similar;
  - `kill` of the host, manager or dashboard pids, or of any claude process; `kill -1` and `kill 0`.
- `claude purge` is host control, including with global flags such as `claude --verbose purge`.
- `pkill`/`killall` accept only name matching and signal flags; any other selector (parent pid, user, group, session,
  terminal, inverted match, pid file) counts as host control.
- Splitting the word with quotes or a backslash (`ki''ll`) is still caught.

### Known limits

- Windows isn't supported on the Machine page.
- node and bun cache sizes aren't measured (there is a hint row). The temp dir and scratchpads aren't cleaned.
- The trash retention is fixed at 7 days.
- `claude --model x purge` (a flag with a value before the subcommand) isn't caught by the shell floor, and neither
  are indirect kills through script files.
- MCP add/remove, health checks and marketplace add/remove are deferred.

## [0.8.0] - 2026-11-29

### Added

- A **Claude** page (`#/claude`) that shows what Claude Code loads on this machine and in each known project, and where
  each item comes from. Pick a project, or "All projects (user)". Seven tabs:
  - **Settings:** the effective value of every key with its source (Managed, Local, Project, User or claude-manager)
    and what it overrides. One-tap edits for a safe allowlist (`model`, `effortLevel`, `outputStyle`, `language`,
    `alwaysThinkingEnabled`, `spinnerTipsEnabled`, `autoMemoryEnabled`, `respectGitignore`, `prefersReducedMotion`,
    `cleanupPeriodDays`), saved to Local, Project (with a "shared" warning) or User. Keys set by managed settings or
    by claude-manager are locked. A read-only Raw view shows masked JSON. The merged view is an approximation;
    `/status` is authoritative.
  - **Skills:** user, project and plugin skills, with an on/off switch through `skillOverrides`.
  - **Plugins:** installed (enable, disable, uninstall, which keeps data) and available from known marketplaces
    (install), through the official `claude plugin` CLI. Plugins that need an install command are refused ("install it
    from a terminal"), and the built-in cm-smart mod is never disabled. Run `/reload-plugins` in a running session, or
    start a new one.
  - **Commands:** list and view.
  - **MCP:** servers per scope with masked env and headers. Project `.mcp.json` servers can be approved or rejected.
    User and local servers are read-only: toggle them with `/mcp`.
  - **Hooks:** configured hooks with their source. claude-manager's own hooks are badged and can't be removed; others
    can be removed after a confirm.
  - **CLAUDE.md:** files in load order (managed, user, ancestors, local, rules, imports, auto memory) with lines and
    size. `~/.claude/CLAUDE.md`, `./CLAUDE.md`, `./.claude/CLAUDE.md` and `./CLAUDE.local.md` are editable with
    conflict protection. Files that look like they hold a secret are view-only.
- Safe writes. Secret values (tokens, keys, passwords, env and header values) are masked on the server and never sent
  to the browser; there is no reveal. Every write changes one key or one file, with conflict protection (Reload on
  "Changed on disk") and an atomic write that keeps file modes. `~/.claude.json` is never written. Read-only mode and
  device auth apply.
  - Settings and CLAUDE.md edits back up the previous file, newest 20 per file, in `~/.claude-manager/backups/`. Each
    backup has a `.source` note naming the file it came from. Creating a new CLAUDE.md has nothing to back up.
  - Plugin actions go through the `claude plugin` CLI, which writes `enabledPlugins` itself; uninstall keeps plugin
    data. The MCP approve/reject moves one server name between two lists.
  - Links pointing outside the project and `~/.claude` are view-blocked and write-refused ("this file is a link to
    somewhere else; edit it in your editor"). User-scope `~/.claude/settings.json` and `~/.claude/CLAUDE.md` linked
    into your dotfiles still work.
  - CLAUDE.md `@imports` are followed only inside the project and `~/.claude`. Imports of secret-looking or dot files
    are never read or shown; Claude Code itself may still load them.
  - Plugin rows from another project are shown read-only under "All projects"; changes run in the plugin's own
    project. Installs show "Installing…", and other Claude settings saves wait until they finish. Claude Code before
    2.1.268 shows "Needs Claude Code 2.1.268 or newer". The cm-smart mod can't be changed here.
  - Unset allowlisted keys show "not set" and can be set. Settings files that use CRLF keep it. Saving a value that comes from another
    scope says "Nothing changed".

### Changed

- Reading Claude Code's config files from a shell (see Security) now asks on a manager, because they can hold secrets.

### Security

- Closes a gap that predates this release: agent shells could rewrite Claude Code's own config and read the dashboard
  token. These now count as host control, so workers are denied, managers are asked, and no grant lifts it:
  - shell commands naming `.claude/settings.json`, `.claude/settings.local.json`, `managed-settings`, `.claude.json`
    or `.mcp.json`;
  - `claude plugin` or `claude mcp` with a changing subcommand (`list`, `get` and `validate` stay allowed);
  - `/api/session` or `x-cm-token`;
  - `claude config set|add|remove`;
  - a WebFetch or MCP fetch to the local dashboard's `/api`;
  - touching a `.claude` folder itself (copy, move, link, delete, extract). Plain reads (`ls`, `cat`, `grep`,
    `git add/status/diff`) stay normal.
- Shell paths are normalised (`//`, `/./`, `..`) before the Claude-config check.
- `.mcp.json` is a protected file for the Edit and Write tools.
- More secret shapes are masked: webhook URLs, `--token=`-style flags, GitLab, Stripe, xAI, npm and Hugging Face tokens,
  and private key blocks. Long hex in docs is shown only when it is clearly a hash.
- Under `~/.claude`, only Markdown files are read for the CLAUDE.md, skills and commands views. Settings, JSON and
  transcript files are never served through imports.
- Shell commands that write anywhere under `~/.claude` (CLAUDE.md, agents, hooks, skills, plugins) count as host
  control. Plain reads stay normal.
- Shell commands that call the local dashboard's `/api` (for example `curl 127.0.0.1:5757/api/...`) count as host
  control.
- Plugin install paths outside the plugins folder are ignored.
- Settings and config files (`settings*.json`, `.claude.json`, `.mcp.json`) are never served through CLAUDE.md imports,
  wherever they are. Other JSON files imported from inside the project are shown masked and read-only.

Known limits. The merged settings view is an approximation. Plugin and frontmatter hooks are not listed. Skills, commands or rules symlinked from outside `~/.claude` (for example into a dotfiles repo) are listed as outside, without a description, and can't be opened here; only `~/.claude/settings.json`, `settings.local.json` and `CLAUDE.md` links into your home folder are followed. Extracting an
archive in place without naming `.claude` isn't detected by the shell floor. Deferred to
0.9.0: editing env and permissions; `~/.claude.json` and user/local MCP toggles; MCP add, remove and health;
marketplace management and plugin update; editing rules, imports, skills and commands.

## [0.7.0] - 2026-11-29

### Added

- Cheaper subagents, automatically. A built-in mod (`cm-smart`, a Claude Code plugin loaded only into manager sessions
  the host starts) routes built-in subagents: Explore runs on the basic tier (haiku) and general-purpose on the work
  tier (sonnet), unless the Agent call names a model. `smart.routing` is `auto` (default), `saver` (also refuses
  upgrades) or `off`.
- Manager model picker: Haiku, Sonnet, Opus or the role default (the manager role's own tier, so a coder manager runs
  on the work tier), each with a cost hint. Live chat managers switch at once. Terminal-mode managers switch within a
  few seconds while the mod and plan guard are active, otherwise on restart; the TUI status line keeps showing the
  start model. The picker wins over `/model` typed in the TUI. The default stays Opus.
- Budgets, on by default: $20/day for all managers together, plus optional weekly (the 7 local days ending today) and
  per-manager limits.
  - Only manager sessions count: ids in `host/state.json` plus ids with their own `budget.perManager` limit, including
    their workers and subagents. Your own interactive Claude sessions never count. Unpriced requests count as $0. The
    day starts at local midnight. A forgotten manager without its own limit drops out of the totals.
  - Budgets are enforced while the dashboard runs, because it pushes spend to the host about every 5 s. With the
    dashboard closed, the last pushed state applies only for the rest of that day; yesterday's pause never blocks today.
  - At 80% you get a warning and saver routing.
  - At 100% the manager pauses once it is quiet (no open turn, running workers or agents, or pending approvals), so
    background work is not cut.
  - At 150% the turn is interrupted at once.
  - **+$5 today** adds to the limit until midnight. A budget pause is never auto-resumed. Your answer to a paused
    manager's policy request is delivered as exactly one turn.
  - Chat managers also get `--max-budget-usd` as a backstop. If it ends a turn, the manager stops and the next message
    restarts it with a fresh cap. Terminal managers get prompts dropped by the mod.
  - Budget page at `#/managers/budget` and CLI `claude-manager budget [set|add]`.
- Live cost visibility: a budget bar on Managers and in sessions, a "ran on Sonnet · $0.08" chip when a turn used
  another model, and a 5-hour rate-limit chip.
- `/cm` inside a manager session shows spend, budget, model and routing at no token cost.
- Permission triage. A cheap haiku pre-screen of the manager's own permission prompts (about $0.00025 per prompt, 200
  per day by default). It starts in **shadow mode**: the card only shows "Triage: looks safe/ask". `auto` can be
  switched on after 50+ decisions with 95%+ agreement with you, and only ever allows reads, project edits, tests and
  simple shell. CLI: `claude-manager triage [mode off|shadow|auto --yes]`.
- Manager authority. You set a delegation scope once and managers decide their workers' permissions inside it.
  - **On by default, and it widens what managers may do for existing installs.** The default scope covers read, edit,
    test, shell, web, mcp, git (not push) and agents. Shell, mcp and web are marked high risk. Narrow it on the Policy
    page (Authority panel) if you want less.
  - A blocked worker is told to report to its manager, who grants access with the `grant_worker` tool (2 h by default,
    12 h max, 24 h hard cap, at most 20 active and 30 per hour) or grants before launching. `grant_worker` is refused
    while the policy is off. Lowering the max grant time cuts longer live grants at once.
  - Grants never open `~/.claude-manager`, secrets, host control, compound shell commands, paths outside the project,
    or `.git`/`.claude` protected files.
  - The Authority panel shows the scope editor, active grants with Revoke / Revoke all, and today's counts.
- Bypass permissions: when you run with bypass permissions, managers also decide owner-only actions (push, publish,
  deploy, release, `rm -r`) for simple, readable commands. Secrets and host/policy control always stay protected.
- `claude-manager doctor` checks that Claude Code is 2.1.332 or newer, which mods need.

### Changed

- Workers' permission prompts are answered "ask your manager" only when a grant from the manager could clear them.
  Otherwise they still reach you as before (policy off, a tool the policy does not model, protected paths, outside the
  project). Worker questions and plan exits (AskUserQuestion / ExitPlanMode) always go to the manager.
- Reading `~/.claude-manager` from a shell (for example `ls ~/.claude-manager`) now counts as host control and is
  asked or denied.
- A `request_policy_change` inside the delegation scope is redirected to `grant_worker`. Only permanent baseline
  changes (`permanent: true`) and caps outside the scope reach you.
- The watcher no longer files requests for in-scope caps.
- Explore now shows as inheriting the manager's model, which is what it does.

### Fixed

- Entering plan mode no longer silently switches a haiku manager to Sonnet (measured at about $0.12 against $0.0027
  for one turn). The mod pins plan turns to the manager's model (`smart.planGuard`, on by default).
- The per-socket keyboard for paired devices: two tabs on one phone no longer fight over it.

### Security

- Workers could call the manager's claude-manager MCP tools. They are now hard-denied.
- The mod registers no permission hooks, because Claude Code's plugin security guard is not active on personal accounts.
- Workers can never edit or read claude-manager's own files (transcript vault, audit, grants, config, policy, mod
  state), even with a grant or in bypass. Managers are always asked.
- Shell commands that touch `~/.claude-manager`, or launch `claude` with `--resume`, `--continue`,
  `--dangerously-skip-permissions`, `--permission-mode`, `--mcp-config`, `--plugin-dir` or `--settings`, count as host
  control. Launches through `pnpm dlx`, `yarn dlx` or `npm exec`, and a leading `CLAUDE_CONFIG_DIR=` assignment, count
  too. Workers are denied; managers are asked.
- In bypass, edits outside the project and to protected files are asked, never silently allowed. Reads keep Claude
  Code's normal behaviour.
- Triage never pre-screens worker prompts, and never screens over-long or masked input.
- Triage auto mode re-checks its proof itself, so editing the config cannot switch it on.

Known limits. Spend figures are list-price estimates from transcripts. Triage spend is not counted in the budget (about
$0.05/day at the cap). Triage auto mode needs proof first (50+ decisions, 95%+ agreement). SendMessage across a process
restart is not used. Mods need Claude Code 2.1.332 or newer. Budgets are enforced only while the dashboard runs. Shadow
triage stats and the grant rate-limit window reset when the host restarts. A terminal manager's pause may wait for the
next 5-second budget push. A `/clear` in a terminal-mode manager starts a new Claude session that claude-manager does
not track, so its spend drops out of the budget. After a host restart, triage `auto` acts as shadow until 50 new
answered decisions rebuild its proof; the host log notes this once a day.

## [0.6.2] - 2026-11-29

### Added

- Terminal mode. A manager can run as the real interactive Claude Code TUI inside the host (a PTY).
  - Switch from the session menu (**Switch to terminal** / **Switch to chat**; pending approvals are denied and the
    manager restarts in the other mode) or with `claude-manager attach <id> [--switch] [--take]`.
  - `attach` puts your terminal in raw mode and follows resizes. **Ctrl-]** detaches and the manager keeps running.
  - The dashboard shows a live terminal (xterm.js, loaded only on that view). **Take keyboard** gives one holder at a
    time.
  - Paired phones can watch but not type unless you set `terminalInput: "paired"`. The default is `"loopback"`, because
    the TUI's `!` bash mode makes typing equal to a shell. Read-only dashboards are view-only.
  - Permission prompts in the TUI are relayed to **Needs you**, and the first answer wins (Needs you, the phone or the
    TUI). A prompt only waiting in the TUI shows "Waiting in terminal" with **Open terminal**.
  - Terminal-mode managers start in the `default` permission mode, so prompts are not skipped.
- Worker control in terminal mode. Subagent start and stop hooks keep a ledger. Stop and pause use a "drain": the
  stopped worker's next tool call is denied with "end now with a short report". The rail, `claude-manager workers` and
  the API work the same in both modes.
- Permission suggestions. The Policy page shows up to 5 cells that blocked work most in the last 7 days, each with the
  smallest safe step (deny to ask, ask to allow), with **Apply** (diff preview) or **File request**.

### Changed

- Worker control in chat mode is more reliable (verified against Claude Code 2.1.332):
  - A stop is confirmed by the worker's own task event, not by the acknowledgement, which is always "success".
  - A worker revived with SendMessage reopens.
  - Resume continues the same worker with SendMessage when it is still in the same process, otherwise it starts a new
    one with the transcript.
  - Stopped workers survive host restarts.
- `claude-manager attach` is owner-only for agents.
- Switching mode while the manager is working asks for confirmation first. **Switch anyway** restarts it and adds a note to check the last step.

### Fixed

- `/compact` shows one "Context compacted" row with the right context %, instead of raw XML.
- Queued turns no longer flip the chat to idle.
- Plan approvals link to the plan in the chat.
- When the host is down, dashboard polling no longer logs 503 errors.
- The session rail no longer jumps under your click.
- Host-child hooks without a policy no longer log snapshot errors.
- Chat messages sent while the keyboard is held or a prompt is waiting are held, then delivered when the turn ends or the keyboard is released.
- The keyboard is released automatically when the holder's device disconnects (for a local browser, when that tab closes).
- Each local browser tab holds the keyboard on its own; the others show "Held by this computer (another tab)".
- A device that took the keyboard and then went quiet for one idle window no longer holds chat messages back.
- Too many relayed permission prompts at once now answer 429 instead of 409.
- Terminal status and exit reason are more reliable.

Known limits. SendMessage across a process restart is not used (a new worker is started instead). The PTY write path
works around a Bun 1.4.2 drain issue. Terminal-mode crashes show one-tap Resume (no automatic resume).

## [0.6.1] - 2026-11-28

### Added

- Project brain. Each project gets a small memory at `~/.claude-manager/brain/<key>/brain.md` (goal, current state,
  decisions, roadmap, open tasks, conventions, don'ts, risks) that survives lost or compacted sessions.
  - New and resumed managers get a summary of up to 6,000 characters, through the SessionStart hook or prepended to
    the first turn.
  - A cheap haiku pass (at most $0.05 per run) updates it after a turn that changed something (rate-limited), at 80%
    context, at exit, on compaction and at session end. A manager's own `BRAIN-UPDATE` block applies without a model
    call.
  - Pinned items cannot be changed by models, and models can only add decisions. Every change is kept in history with
    Undo, and secret-looking text is rejected.
  - Optional mirror into Claude Code's auto memory (`brainMirrorToAutoMemory`). It honours `storePromptText: false`.
  - Brain page (`#/managers/brain/<key>`) with inline edit, pins, history, Undo and a weekly cost line. The session
    view has a Brain rail tab, **Checkpoint now** and a context meter.
  - Health fix "Start a new manager with the project brain" hands over the open tasks and recent messages.
  - `install` adds the SessionStart, PreCompact, Stop and SessionEnd hooks. `uninstall` restores settings byte for byte.
- Automatic resume after a mid-turn crash, for pinned managers only. It backs off 10 s, 60 s, then 5 min, and the 4th
  crash in the window counts as a crash loop. It never resumes during an unsafe git or owner-only step. The health
  strip shows a countdown and **Resume now**, and the crash note is sent once.
- **Allow for 24 hours** on policy request cards, with a **Revoke now** button. Requests from one manager within
  2 minutes are grouped with Approve all / Deny all, and you get one notification per burst. `policy show` lists
  temporary cells with their expiry.
- The manager controls its workers. The manager role has `TaskStop`, `SendMessage` and the `list_workers` tool, with
  rules: pause means stop and note it, resume means SendMessage, never stop a worker running git.
  - Workers can never stop, pause or message other agents or the manager (policy floor `worker:agent-control`, not
    overridable). The manager cannot stop a worker in the middle of a git or owner-only command
    (`worker:unsafe-stop`).
  - Owner controls: the Workers rail shows per-worker status with Pause, Resume, Stop, Force stop and Stop all (both
    confirm). CLI: `claude-manager workers [<manager>] [--json]`, `workers stop|pause|resume <manager> <task>
    [--force]`, `workers stop <manager> --all --yes`. API: `/api/managers/:id/workers*`. Every action is audited.
  - Claude Code has no real pause, so a pause is a stop that keeps the transcript and resume continues it.
- `doctor` warns when the hook does not point at the live binary.

### Changed

- Hooks now run a private copy at `~/.claude-manager/bin/claude-manager`, which only `install` and `update` replace,
  so a dev build cannot change the live hook. After upgrading, run `claude-manager install` once.
- Managers still need Claude Code 2.1.332 or newer.

### Fixed

- Words like "push" inside a `git commit -m` message no longer trigger owner-only. A real `&& git push` or `$(…)` is
  still caught.
- Writes to the session's own Claude Code scratchpad are allowed (the secret floor still applies).
- Commands that control the host or policy stay owner-only, and the `host.sock` match is now a whole token.
- Test runs use a temp home and a watchdog. Agent-started dashboards that are left behind are reaped (never the
  owner's port). Lock waits use a monotonic clock and fail with the holder pid instead of hanging.

Known limits. The stream-json task and stop shapes and SessionStart injection are documented but not yet verified
live, and fallbacks are in place. Workers in terminal-mode managers cannot be controlled individually yet.
Audit-based permission suggestions moved to a later version.

## [0.6.0] - 2026-11-28

### Added

- Managers. A background host daemon owns manager sessions, so the terminal, the dashboard and your phone are all
  clients of the same session. Control it with `claude-manager host start|stop|status`. The dashboard starts it on
  demand.
- Managers page. Start a manager (one pinned per project) and see its status, health, workers and cost. Other live
  sessions get **Continue here**, which resumes the session when that is safe and forks it otherwise.
- Session chat in the dashboard. It has streaming output, tool rows, interrupt, "Load earlier", inline approval and
  question cards (the first answer from any device wins), a health strip with one-tap fixes, and a mobile layout.
- Needs you inbox. All pending approvals and policy requests in one place, with a badge in the nav.
- Policy change requests. A manager calls the `request_policy_change` MCP tool, you approve or deny with one tap, the
  policy is applied and the manager is told. A watcher files a request on its own when a worker is blocked 3 times in
  30 minutes.
- Phone access. Run `claude-manager dashboard --host 0.0.0.0` (or set `dashboardHost`), then pair a phone with
  `claude-manager devices pair`: an 8-character code, valid 10 minutes, single use. `devices revoke <id>` (or `--all`)
  closes that device's live sockets within a second. Loopback needs no pairing. `allowedHosts` and `allowedOrigins`
  cover VPN and proxy names. TLS is not built in, so use your VPN or a reverse proxy.
- `claude-manager run [prompt]`, a terminal client for managers. Ctrl-C interrupts, and pressing it twice detaches while
  the manager keeps running. Approvals are prompted y/N on a TTY. `--attach <id>` reattaches.
- A private transcript vault keeps a copy of each host session and restores it before a resume if Claude Code's
  retention removed it. Crashes are classified and recovered with a one-tap **Resume**.
- Double-writer guard. The policy hook denies a terminal `claude --resume` into a session the host owns.
- `notifyCommand`: an exec-form command run on approvals, requests, crashes and turn end when no client is watching.
- `doctor` Host section: socket modes, stale pid, vault size, guard off and a pairing hint.
- Requires Claude Code 2.1.332 or newer (the tested version). Login works as usual.
- Known limits. Brain (project memory), auto mid-turn resume, Take over, "Allow for 24 hours" on approval cards, and QR
  and terminal pairing modes are not in this release. They are planned for v0.6.1 and v0.6.2.
- Transcript paths, health facts and per-connection unsubscribe are now recorded correctly by the host.
- Commands that control the claude-manager host or policy (`claude-manager host|run|devices|policy|sleep`, or anything touching `host.sock`) are owner-only for agents.

### Changed

- Managers takes the Live slot in the nav. Live sessions is now a switch inside Managers, and `#/live` still works.
- The escalation deny reason now mentions `request_policy_change`.

## [0.5.0] - 2026-11-28

### Added

- Owner sleep mode. Start it with `claude-manager sleep on [--until 07:00] [--max-continues N]`, or with the panel on
  the Policy page. End it with `sleep off`. `sleep status` and `sleep report` show the state and the night report.
  - The manager decides on its own while you are away. `AskUserQuestion` is denied with "decide yourself".
  - Owner-only actions (push, publish, deploy, recursive delete) are queued for you, not run. The manager lists them
    in its report.
  - Every Claude Code session on the machine denies instead of waiting on a permission prompt
    (`permissions.denyInsteadOfPrompting`; needs Claude Code 2.1.319 or later). `sleep off` restores
    `settings.json` byte for byte.
  - A Stop hook keeps the manager working for up to N extra turns per session (default 10).
  - A private night report is stored under `~/.claude-manager/sleep/` (last 5 nights). It never goes to the database
    or the audit log.
  - A "While you slept" summary banner on Overview, Agents and Policy, with decisions, escalations and queued actions.
  - The dashboard ends sleep automatically at the wake time. Without a dashboard, run `sleep off`.
  - `doctor` checks: a leftover `permissions.denyInsteadOfPrompting` when sleep mode is off (sleep ended but prompts
    still denied), Claude Code older than 2.1.319, missing or edited sleep hooks, and a note while sleep is on.
- API: `PUT` and `DELETE /api/policy/sleep`, and `GET /api/policy/sleep/report`.

### Changed

- Re-applying a preset keeps an active sleep.
- Changes that would break sleep (Autonomous, project scope, escalate off) are refused with "run claude-manager sleep
  off first".
- Disabling the policy ends sleep.

### Fixed

- Overview now shows policy banners on a fresh install with no data.

## [0.4.2] - 2026-11-28

### Added

- Projects as a directory tree (the default view, with a Tree | List switch). Folder chains are compacted and each
  folder shows totals. Arrow-key navigation works, and search opens the folders that contain a match. Temporary
  directories are hidden behind "Show temporary (N)".
- Hide projects: one, several or a whole folder.
  - Hidden projects disappear from the Projects page only. Their data is kept, and Undo is offered after hiding.
  - A Hidden (N) view lists them so you can unhide them, and "Hidden via" shows which entry hides a project.
  - Hiding works by path prefix, so a folder entry also hides projects added under it later. The dialog lists any
    extra projects that a parent or `~` entry would hide.
  - Hiding `$HOME` needs an explicit "I understand", and `/` is refused.
  - Invalid hand-edited entries are ignored, and a "Clean up" action removes them.
  - Config: `hiddenProjects`. CLI: `claude-manager projects list [--hidden] | hide <path...> | unhide <path...>`.
- Sessions are grouped by day (Today, Yesterday, then dates, newest first). There are new Started and Duration
  columns, and an absolute date under Last active. Phones get a compact layout.
- Archive sessions.
  - Archive one or many sessions by hand, with Undo.
  - Empty sessions (0 requests) are archived automatically. This is on by default. Turn it off with the
    `archiveEmptySessions` config field or the checkbox on the Sessions page.
  - An Archived (N) view lists them. New activity in an archived session brings it back.
  - Unarchive does not apply to "Empty" rows while auto-archive is on.
- Delete archived sessions permanently.
  - This removes them from claude-manager's database, and sync does not import them again. Claude Code
    transcripts are not touched, so `claude --resume` still works. There is no undo.
  - Empty sessions that are still live (active within 15 minutes) are refused.
  - The policy audit log is kept on purpose.
  - CLI: `claude-manager sessions list [--archived] | archive <id...> | unarchive <id...> | forget <id...> [--yes]`.
- A "Leftover processes" card on Overview. It flags claude-manager dashboards whose parent process is gone,
  headless Chrome left over from automation, and orphaned bun processes. Each entry shows its memory use and a
  `kill <pid>` hint. Dashboards you started on purpose are listed separately under "Other dashboards". The card is
  read-only. API: `GET /api/machine/processes`.

### Changed

- Policy page when the dashboard runs from source: it shows a banner and disables the apply controls up front,
  instead of failing after you fill in the form. Set `CLAUDE_MANAGER_DEV_POLICY=1` to enable them for development.
- Escalation and deny reasons now name the real cause and one fix. For example: a command containing `$`, a
  backtick or a glob should be a plain command or a script file; a path outside the project should be written
  inside it; an owner-only action goes through the manager. The reason never echoes the input.
- API additions:
  - `GET /api/projects?hidden=exclude|only|include`, which also returns `hidden_count`.
  - `GET` and `PUT /api/projects/hidden` (`PUT` needs `If-Match`).
  - `GET /api/sessions?archived=exclude|only|include`, which also returns `archived_count`.
  - `PUT /api/sessions/archive`.
  - `POST /api/sessions/forget` with `confirm: true`. A 409 response lists the refused ids.
  - `GET` and `PATCH /api/sessions/settings`.

### Fixed

- The secret check no longer flags code files such as `project.env.ts` or `process.env`. It still catches `.env`,
  `.env.*`, `*.env`, `.envrc*`, `*.key*` and `*.pem*` (except code extensions), `*credentials.json` and
  `*service-account.json`, including forms such as `@.env` and `HOST:.env`.
- `eval` inside a filename (for example `policy.eval.ts`) no longer counts as a shell `eval`.
- Archive and forget requests that arrive during a background sync are no longer undone by it, and a forgotten
  session cannot come back within the same sync.

### Notes

- Database migration v5 adds `sessions.archived_at` and the `forgotten_sessions` table.
- Rollback to 0.4.1 or older: a v5 `data.db` cannot be opened by older binaries. Delete `~/.claude-manager/data.db`
  (or the one under `$CLAUDE_MANAGER_HOME`) and let `sync` rebuild it. Archive marks and the forgotten list are
  lost, so forgotten sessions are imported again.

## [0.4.1] - 2026-11-28

### Added

- Escalate to manager. With escalate on, a worker's action (any subagent, including built-in agents such as
  general-purpose, Explore and Plan) is sent back to the manager instead of prompting you whenever its cell is
  Ask or Default. The worker gets a deny that tells it to stop and report to the manager. This includes
  owner-only actions such as push.
  - Only the manager's own session prompts you.
  - Exceptions: Read stays Default (in-project reads follow Claude Code), and tools the policy does not model
    are unaffected. Allow and Deny cells and the secret floors are unchanged.
  - The manager preset prompt has a new "Blocked workers" section: collect the requests, decide, and ask you once.
  - Escalate is on by default for new setups. It is not set for an existing 0.4.0 policy, and nothing changes
    until you act. Re-applying a preset, from the CLI or the dashboard, turns escalate on. The CLI prints this,
    and the dashboard pre-ticks the box. Untick it or pass `--no-escalate` to keep it off. After that,
    re-applying keeps your stored choice.
  - CLI: `claude-manager policy escalate on|off` and `policy apply <preset> --no-escalate`. `policy show` prints
    the state.
  - Dashboard: a checkbox on setup, an Escalation switch, "→ manager" markers on escalated Ask cells, "asks
    manager" in the effective permission text, and an "Escalated" badge in the audit.
  - API: `PATCH /api/policy` with `{"escalate": true|false}`.

### Fixed

- CLI and dashboard writes no longer overwrite each other. Config, policy, `install` and `uninstall` writes now
  take a lock file, `config.lock`, in `~/.claude-manager` (or `$CLAUDE_MANAGER_HOME`). A lock left by a dead
  process is cleared automatically (on a different machine, a lock older than 2 minutes is treated as abandoned). If another process holds the lock for more than
  10 seconds, the command fails with "another claude-manager process is changing config (pid N); try again".
- A broken `manifest.json` is now reported as a server error (500) that names the file, not as a bad request.
- The config lock no longer lets two processes hold it when a stale lock file is empty or malformed, and it no
  longer breaks a live holder on the same machine by age.
- Audit: escalated actions are recorded as deny with a rule starting `escalated:`. `policy audit --decision ask`
  doesn't list them.

### Notes

- No database migration: the schema stays at v4.
- Rollback to 0.4.0: 0.4.0 ignores `escalate` in the policy snapshot, so worker asks prompt you again as soon as the 0.4.0 binary runs. Its hook, `policy show`, `policy audit` and agent and tier edits keep working. 0.4.0 does reject the `policy.escalate` key in `config.json` for policy edits that keep the stored policy (`policy set`, `enable`, `disable`, and the dashboard's cell edits and Turn off), failing with `policy: unknown field "escalate"`. To clear it, delete the `"escalate"` line from `policy` in `~/.claude-manager/config.json` (or `$CLAUDE_MANAGER_HOME`), which keeps your overrides; or run `policy apply <preset>` with 0.4.0, which drops the key but resets your cell overrides.

## [0.4.0] - 2026-11-28

### Added

- Permission policy, so workers stop asking for every tool while you stay in control:
  - Three presets, Strict, Balanced (recommended) and Autonomous, decide per role what workers may do
    without asking. The capabilities are read, edit, test, shell, web, agents, git, push and mcp. Balanced is
    recommended because shell still asks there; Autonomous lets workers run any shell command without asking.
  - Owner floors are written to your settings and cannot be switched off from the UI. Push, publish, deploy
    and recursive delete ask you, and push can't be set to allow (until 0.9.0). These checks read the command text, so
    unusual forms may not be caught. Secrets (`.env*`, keys,
    credentials) are always denied.
  - The policy runs as a PreToolUse hook, `claude-manager hook pre-tool-use`, in the same binary. The hook
    fails open: if it fails, Claude Code's normal prompts apply.
  - Applying is atomic and shows a preview diff before anything is written. Your own existing rules are never
    removed. A repo that ships its own agent file with the same name as a managed role does not inherit that
    role's rights.
  - Scope is user (`~/.claude/settings.json`) by default. `--scope project` writes
    `.claude/settings.local.json`, never the committed file. `defaultMode` is only changed if you opt in with
    `--accept-edits`.
- `claude-manager policy show | apply <preset> | set <row> <capability> <allow|ask|deny|default> | enable |
  disable | audit`. `apply` takes `--scope user|project`, `--accept-edits`, `--dry-run` and `--yes`.
- Dashboard:
  - A Permission policy page (`#/policy`, reached from Agents) with preset setup, a diff preview, a confirm
    step, a per-role matrix editor (edited cells are marked) and the owner floors.
  - A "Set up policy" banner on Overview, Agents and agent detail until a policy is enforced.
  - An "Effective permission" column on Agents (wide screens) and a Permissions panel on agent detail.
  - A policy audit table (`#/policy/audit`) with filters.
- Policy audit: each allow, ask and deny the hook decides is logged locally, without tool inputs, paths or
  commands. Rows are kept 30 days or up to 200,000 rows, the log file rotates at 5 MiB, and `sync` ingests it.
- `doctor` checks whether the policy is enforced, and whether the hook is missing, edited or points at a moved
  binary. It also checks for a stale snapshot, session modes, deny rules that conflict with the policy, and
  managed settings (including `managed-settings.d`).

### Changed

- The role names `main` and `unknown` are reserved.
- Sync warnings are shown in the CLI and in the dashboard header.
- The dashboard header is more compact on narrow desktop widths.
- `install` and `uninstall` refresh the policy snapshot, so reinstalling into a project keeps the policy working.
- Database migration v4 adds the `policy_decisions` table.
- Rollback: a binary older than 0.4.0 cannot open a v4 `data.db`. To downgrade, delete
  `~/.claude-manager/data.db` (or `$CLAUDE_MANAGER_HOME/data.db`). `sync` rebuilds it from your transcripts;
  only the policy audit rows are lost. To remove the policy, run `claude-manager policy disable` or
  `claude-manager uninstall`.

### Fixed

- `uninstall` now restores `settings.json` byte for byte even when it had no `env` section. This bug existed
  before 0.4.0.

## [0.3.0] - 2026-11-28

### Added

- Agents page (`#/agents`, fourth item in the navigation):
  - A list of every agent: preset, custom and external (built-ins, hand-written files, and plugin agents seen
    in your usage), grouped by level by default. Built-in agents have descriptions from the Claude Code docs.
  - A detail view per agent with its prompt, tools, install files and their state (installed, edited, missing
    or shadowed), 30-day usage and warnings.
  - A hierarchy panel: You, the main agent, then the Think, Work and Basic tier cards with the model, the
    price per MTok and the 30-day cost.
- Create, edit, delete, disable and enable managed agents from the dashboard. Deleting asks for confirmation,
  leaving a form with unsaved changes asks first, and each save shows a notice with the live-effect note.
- Edit the model behind a tier from the dashboard (`GET /api/tiers`, `PUT /api/tiers/:tier`). The model picker
  shows prices and a 30-day cost estimate (the same tokens re-priced), a "Newer" hint, a preview of the
  affected agents and a warning when you switch model family. The notice says: "Applies to new Claude Code
  sessions; running sessions reload settings and may switch on their next request — restart them to be sure."
- `claude-manager dashboard --read-only` turns all writes off. The UI hides the controls and the API
  returns 403.
- `claude-manager roles edit <name>` with `--description`, `--tier`, `--pin`, `--default`,
  `--tools <A,B|all>`, `--prompt-file`, `--enable` and `--disable`. It shares code with the dashboard and
  gives the same result. `--tier`, `--pin` and `--default` are mutually exclusive, and so are `--enable` and
  `--disable`.
- Safer dashboard writes: every write needs a per-process token and a same-origin request, a JSON body of at
  most 64 KiB, and an `If-Match` header (412 when it is stale, 428 when it is missing). `config.json` is
  backed up before each write (the last 20 are kept in `~/.claude-manager/backups/`) and written atomically.
  If applying a change fails, config and files are rolled back. An agent file you edited by hand blocks writes
  with a 409 and an `install --force` hint.

### Changed

- **Breaking:** `claude-manager tier set <tier> <model>` now rejects aliases (`opus`, `sonnet`, `haiku`,
  `fable`, `best`, `opusplan`, `default`, `inherit`) and ids longer than 128 characters. Claude Code needs a
  full model name in `ANTHROPIC_DEFAULT_*_MODEL`. Use a full id such as `claude-opus-5-5`. `tier set` also
  prints the new-sessions note.
- Session detail: a capped summary row (Models, Tools used, By role) and tabs (Requests, Agents, Prompts).
  The Agents tab is a searchable, paginated table and replaces the unbounded tree.
- Roles page: one table with a By role / By model / By tier switch replaces the three stacked tables. Each
  role has an "Open on the Agents page" link. Old `?group=` links still work.
- Projects page: shows the full working directory (`~`-relative) under each project name, with a copy
  button, and groups by folder by default. Rows are classified as Project, Worktree, Temp dir, Home or Other,
  with a Kind facet. Temp dirs, home and paths outside home go into named groups at the bottom.
- A broken `config.json` is reported as a server error (500) by the API, and the dashboard header shows it
  before sync errors.
- Upgrading from 0.2.0: 0.2.1 was never published as a tag, so its migration (v3, below) applies to you. The
  first sync reads all transcripts again once. 0.3.0 adds no database migration.
- Rollback: binaries older than 0.2.1 cannot open a v3 database (see the 0.2.1 note). Config backups are in
  `~/.claude-manager/backups/`.

### Fixed

- Concurrent dashboard saves can no longer silently overwrite each other.
- Agent names such as `__proto__` are rejected.
- Browser Back while editing keeps the history intact.
- A network error is no longer shown as "read-only".
- A directory or broken symlink in an agents folder no longer breaks the Agents page.

## [0.2.1] - 2026-11-28

### Added

- A "rerouted" indicator wherever a request was served by a different model than the one requested: a badge
  and filter in a session's request table, a chip in the session header, a marker on Sessions, a column on
  Roles and a count under the Requests card on Overview.
- Fable models have their own colour (plum).
- Custom roles and external agents (such as `general-purpose`, `Explore` or `fork`) use outlined colours,
  so they stand apart from the preset roles.
- `doctor` warns when model routing can be overridden: `ANTHROPIC_BASE_URL`,
  `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, a project agent file that shadows an installed role, or unmapped
  model aliases.

### Changed

- The cost heat marker is gone.
- The Kind column in By role shows preset, custom or external.
- Database migration v3 adds the requested model to each request. The first sync after upgrading reads all
  transcripts again once, which can take a minute on a large history.
- Rollback: a v0.2.0 binary refuses a v3 database with
  `data.db schema v3 is newer than this claude-manager (v2); upgrade the binary`. To downgrade, run
  `sqlite3 ~/.claude-manager/data.db "PRAGMA user_version = 2"` first (use `$CLAUDE_MANAGER_HOME/data.db`
  if you set that variable). The extra column stays in the file and is harmless.

### Fixed

- The screen no longer flickers on auto-refresh. Changing the range or a filter dims the table instead of
  showing a loading skeleton.
- Roles page: grouped rows no longer repeat the group value, the Σ clutter is gone, the cache subtotal is
  filled in, Kind is correct, column widths fit their content, the layout works at 1024px, and a search with
  no matches says so.
- The sync status icon, the mobile navigation (all five links fit) and mobile page titles.
- KPI deltas no longer show huge percentages when the previous period was tiny.
- Number and time formats, and "1 requests".
- New roles appear without restarting the dashboard, and an invalid `config.json` is reported.

## [0.2.0] - 2026-11-27

### Added

- Colour system: opus is blue, sonnet is orange and haiku is teal. Roles have their own colours and icons,
  and status, cache hit rate, context level and stop reason are colour coded. The cost column shows a heat marker.
- Icons throughout the dashboard.
- Table toolkit on every table: search, facet filters with counts, grouping with subtotals, column visibility,
  row density, pagination with a page size of 25, 50 or 100, and table state kept in the URL.
- Redesigned Projects, Roles (grouped by tier, with By model and By role tables), Live (context levels)
  and Session detail (request table with filters, plus models, tools and agents panels).
- Search over a session's requests.
- Favicon.
- MIT license.

### Changed

- The Overview chart stacks cost by model family.
- Live refreshes when new data is synced, not every 5 seconds.
- The dashboard `project` filter matches the project exactly, not by substring.
- Database migration v2 adds indexes. A v0.1.0 binary refuses a v2 database with
  `data.db schema v2 is newer than this claude-manager (v1); upgrade the binary`. To downgrade, run
  `sqlite3 ~/.claude-manager/data.db "PRAGMA user_version = 1"` first (use `$CLAUDE_MANAGER_HOME/data.db`
  if you set that variable). The indexes stay in the file and are harmless.

### Fixed

- Mobile title truncation.
- Stale data shown for a moment when switching between sessions.
- Focus ring on the chart.
- Mobile tap targets.

## [0.1.0] - 2026-11-27

### Added

- Role installer: `install` writes six preset role agents (manager, architect, researcher, coder,
  reviewer, writer) to `~/.claude` or `./.claude` (`--scope project`) and maps the opus/sonnet/haiku
  aliases to tier models in `settings.json`. `--dry-run` previews, `--force` backs up files it did not
  create, `--main-agent` sets the main session agent.
- `uninstall` reverts exactly what `install` wrote, keeps files you edited afterwards, and can delete
  local data with `--purge-data`.
- `roles` lists roles and lets you move a role to another tier, pin a model, add or remove custom roles,
  and disable or re-enable presets. Changes apply to every installed scope.
- `tier` shows and changes the model ID behind each tier, so role files stay the same when model
  names change.
- `doctor` checks Claude Code, installs and settings, and exits 1 if any check fails.
- `sync` imports Claude Code transcripts incrementally into a local SQLite database
  (`~/.claude-manager/data.db`). Prompt text can be excluded with `"storePromptText": false`.
- `stats` shows token usage and estimated cost grouped by model, role, project or day, with
  `--since`, `--project`, `--limit` and `--json`. Prices can be overridden in
  `~/.claude-manager/pricing.json`.
- `dashboard` serves a read-only local web dashboard of usage, estimated cost and context use on
  127.0.0.1 (default port 5757, `--port` or `dashboardPort` to change). It runs in production mode,
  with no dev overlay.
- Dashboard look: light and dark themes that follow the OS, plus a toggle.
- Dashboard overview: four KPIs with deltas against the previous period, a daily cost chart stacked
  by model, top projects and sessions, and cost per tier.
- Dashboard sessions: sort, search and project filter are stored in the URL, so views can be shared.
  The page refreshes by itself when new data arrives and shows a "Synced Ns ago" indicator.
- Single-binary releases for macOS and Linux (x64, arm64) with `SHA256SUMS`, an `install.sh`
  installer, and an experimental Windows build.
- `update` replaces the binary with the latest release after verifying its checksum;
  `update --check` only reports whether one is available.

### Changed

- Dashboard errors are clearer and offer a Retry button. Keyboard focus is visible and the layout
  works on mobile.
