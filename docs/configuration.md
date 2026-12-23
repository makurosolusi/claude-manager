# Configuration

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `CLAUDE_MANAGER_HOME` | `~/.claude-manager` | State directory: `data.db`, `config.json`, `pricing.json`, backups. Installed hooks ignore it, because a repository's `.claude/settings.json` can set it: they use the directory their own binary is in (`<dir>/bin/claude-manager`), or `~/.claude-manager` for a binary that `install` didn't put there. Run `claude-manager install` with it set to use another directory. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code config directory. Transcripts are read from its `projects` folder, and user-scope installs go here. |
| `CLAUDE_MANAGER_CLAUDE_BIN` | unset | The Claude Code program to run: a full path, or a name looked up on `PATH`. The `claudePath` setting wins over it. |
| `CLAUDE_MANAGER_DEBUG` | unset | Print stack traces for unexpected errors |
| `CLAUDE_MANAGER_DEV_POLICY` | unset | Set to `1` to change the protection from a dashboard that runs from source. |

## config.json

`~/.claude-manager/config.json` holds your settings. The CLI also writes tier, role and install state to this file. Keys of removed settings (`archiveEmptySessions`, `hostIdleSuspendMin`, `workspaceIdleStopMin`, `approvalTimeoutMin`, `crashMaxResumes`, `crashWindowMin`, `brainCheckpointMinIntervalMin`) still load; they are ignored and dropped on the next write.

| Field | Default | Meaning |
|---|---|---|
| `storePromptText` | `true` | Store prompt text in `data.db`. `false` keeps metadata only. |
| `dashboardPort` | `5757` | Port for `dashboard`. `--port` overrides it. |
| `dashboardPrivacy` | `false` | Start `dashboard` in privacy mode (same as `--privacy`). |
| `autoUpdate` | `true` | Install a new release by itself, only when it is safe: a supervised dashboard, a plain release at least 24 h old that is newer than the running version, no busy chats, no open dashboard terminals. A rolled-back version is not tried again. A missing key reads as on. |
| `dashboardHost` | `127.0.0.1` | Address `dashboard` binds to. `--host` overrides it. |
| `allowedHosts` | none | Extra Host header names to accept (VPN, proxy such as Caddy). Works on a loopback bind too; proxied requests must pair. |
| `allowedOrigins` | none | Extra `http(s)://` origins to accept. |
| `hiddenProjects` | none | Absolute project paths hidden from the Projects page. Each entry also hides everything under it. Managed with `projects hide` and `unhide`. |
| `smart.routing` | `auto` | Subagent routing: `auto`, `saver` or `off`. |
| `smart.planGuard` | `true` | Pin plan-mode turns to the manager's model. |
| `smart.budget.enabled` | `false` | The one budget switch. Off: spend is tracked and one notice a day appears once it passes `dailyUsd`; nothing is paused or downgraded. On: the limits below pause managers. Any saved limit with no `enabled` key counts as on; with no saved `dailyUsd` there is no global daily limit. |
| `smart.budget.dailyUsd` | `20` | Daily limit for all managers together, in USD. |
| `smart.budget.weeklyUsd` | none | Optional limit over the 7 local days ending today. |
| `smart.budget.perManager` | none | Per-manager `dailyUsd` / `weeklyUsd`. They pause only while the budget is on. |
| `smart.budgetOverride` | `{ date: "", extraUsd: 0 }` | The "+$5 today" stack: local date and extra USD. Set by the button or `budget add`; resets at midnight. `pressedAt` is set only by your own button press. |
| `smart.goOn` | `{ afterAdd: true, newDay: false }` | Whether a chat a limit cut in the middle of an open request goes on by itself, once, within 12 hours: after your own "+$5 today" press, or at midnight. |
| `hostMaxManagers` | from the machine | Managers the host runs at once (1-16). Absent = half the cores (2 to 8), at most one per 2 GB of RAM; at the cap the oldest quiet manager is suspended to make room (the start result says which); only when every manager is busy is the start refused (409). |
| `notifyCommand` | none | Command as an argv array (no shell). Runs on approvals, requests, crashes and turn end when no client is watching. None = the system notifier. |
| `autopilot` | `true` | Managers recover by themselves and clean up after agents. |
| `drive` | `true` | Drive: a manager that is idle for 10 minutes with open tasks (todo or in progress, not given to `owner`) and nothing running gets an app turn telling it to go on. At most one wake per 20 minutes (doubling while nothing changes), 12 a day, and it stops after 3 wakes with no progress until the task list changes. Needs `autopilot`. |
| `logDetail` | `full` | What Logs › What happened records per action: `full` (project, file or folder and the command, secrets removed), `basic` (names only, no command) or `off` (who, what kind and the outcome). Owner only. |
| `marketAgentPublish` | `true` | Let a manager publish to a market with your saved token. Turning it back on after off needs you, not an agent. |
| `brainMirrorToAutoMemory` | `true` | Also write a short brain summary into Claude Code's auto memory for the project (`claude_manager_brain.md` plus one MEMORY.md index line). |
| `claudePath` | none | Full path of the Claude Code program. Absent = found automatically, see [Finding Claude Code](#finding-claude-code). `claude-manager config set claudePath <path>` and the Claude page run `<path> --version` first and refuse a program that is not Claude Code. `config reset claudePath` goes back to automatic. Owner-only: refused from an agent session and from `PUT /api/config` (a manager's shell, MCP `app_change`). |
| `terminalInput` | `loopback` | Who may type in a terminal-mode manager: `loopback` (local browser only) or `paired` (paired phones too). |
| `soundConfirm` | `app:needs-you` | Sound played when Claude asks for permission: `app:<name>`, `system:<Name>` or `custom:<file>`, none = off. Without a display every sound starts off. See [Sounds](cli.md#sounds). |
| `soundRequest` | `app:needs-you` | Sound played when a message needs your yes or no in Inbox. While `soundMessage` is off and this is not set, it is off too. |
| `soundMessage` | `app:message` | Sound played for any other message for a manager; at half the volume when nothing is asked of you. |
| `soundChat` | `app:chat` | Sound played for a private chat message. While `soundMessage` is off and this is not set, it is off too. |
| `soundBrowserOpen` | a system sound | Sound played when an agent opens a browser. |
| `soundTurnEnd` | none | Sound played when a main session's turn ends while its workers still run. |
| `soundAllDone` | none | Sound played when a main session's turn ends and none of its workers is left running (played instead of `soundTurnEnd`; with none set, `soundTurnEnd` plays at that moment too). |
| `ownerLanguage` | none | Language every manager and worker uses toward you (`id`, `Indonesian`): 2-40 letters, spaces or hyphens. Injected as one line at session start and into worker briefs. Product artifacts stay English. `config set ownerLanguage id`; none follows your messages. With Indonesian, the Workspace is in Indonesian too (the other pages stay English for now); choose another language, or none, to get English back. |
| `managerApprovals` | `true` | A manager may answer its own workers' permission prompts, with a reason; each answer is logged and you can still answer first. Never lifts a Block. Owner only (the dashboard, or `config set` in your own terminal). See [managers.md](managers.md). |
| `managerApprovalGraceMin` | `2` | Minutes (1 to 10) a worker's prompt waits for its manager while you sleep, with `managerApprovals` on, before it is denied. Owner only. |
| `soundVolume` | `0.7` | Volume of every sound, 0 to 1. |
| `voice.enabled` | `true` | Manager voice: a short spoken update when a manager is done or needs you. It works once the speech token is stored (see [Manager voice](#manager-voice)). |
| `voice.where` | `auto` | Where it speaks: `auto`, `computer` (this computer) or `browser`. Spoken updates never go to Telegram; there you get the usual text. An older `telegram` value reads as `auto`, and an old `voice.telegram` key is ignored. |
| `voice.awayMin` | `5` | Minutes (1 to 120) you must be away from this computer and the dashboard before it speaks. |
| `voice.maxPerHour` | `6` | Most spoken updates per hour (1 to 30). |
| `voice.whenPresent` | `false` | Also speak while you are using this computer or the dashboard: in a dashboard tab with sound on, else on this computer. Quiet hours, sleep mode and `voice.maxPerHour` still apply. |
| `voice.baseUrl` | `https://nguomong.malikkurosaki.com/v1` | Speech server (OpenAI-style `/audio/speech`). Owner only. |
| `voice.model` | `auto` | Speech model. `auto` asks the server for its models (`/models`) and picks the speech one, else `supertonic-3`. Owner only. |
| `voice.voice` | `F1` | Voice name; Settings › Voice lists what the server offers (F1 to F5 read as Female 1 to 5, M1 to M5 as Male 1 to 5). |
| `voice.lang` | none | Language the voice reads your managers' words in, as a code such as `ja` (Settings › Voice › Language is a list to search). None follows `ownerLanguage`; with that Indonesian, English or unset, each text's own language decides. Spoken updates, the test and other fixed sentences exist in Indonesian and English only: with another language here they use `ownerLanguage` when it is one of the two, else English. |

## Manager voice

The voice runs on every computer, a node included: you hear it on whichever one you use. Settings › Voice › More voice settings › Spoken updates holds it: the switch with one plain line (for example "Ready. Right now it would speak in this browser."), when it last spoke and the last problem, Where, and the away minutes. The key, the address, the model, the voice and the language are chosen in the three steps above it (see [Speech providers](#speech-providers)). Each voice has a ▶ preview that plays a short sample in this browser (at most one every 3 seconds; previews do not count toward `voice.maxPerHour`). Keys are kept in the secret vault. The key only goes to the address you chose: a saved address that can't be used (not https, except localhost) is refused when you save it, and if one is already saved the voice stays silent and Last problem says so, never falling back to the default server. While you use this computer or the dashboard, updates stay text; the open dashboard tab tells the host you are here (at most once a minute, only while the tab is visible and you move or type). If the background service is not running the card says the voice is paused; if the voice could not start it says why; only a host too old to know the voice says Manager voice starts after the next update.

**Voice replies.** Say it in plain words ("bacakan", "read it to me") and a manager's answers to you are spoken too, in that conversation only. You can also switch it in the menu of the message box's voice button, which has a dot while it is on (saying "pakai teks" turns it off too). It also turns itself off after 6 hours without a message from you in that conversation, and the message box then says "Voice replies turned off after a quiet stretch" until you close the note. Without the speech key the mode still turns on, and that menu says "Voice isn't set up yet" with a link to the key field in Settings › Voice › Manager voice. Turning it on needs a message from you to that manager in the last 15 minutes. Voice replies play in the dashboard or on this computer only; a Telegram conversation stays text. An older background service that does not know voice replies simply has no such entry.

**Pause and stop.** While a voice speaks in a dashboard tab, a small bar in that tab shows who speaks, with Pause, Stop and, for voice replies, Turn voice off (in an open chat with subtitles the buttons sit in the subtitle bar). Go on continues in the middle of the sentence; what came meanwhile waits behind it, also a newer answer. Stop ends this answer only. Alt+Shift+P (⌥⇧P on a Mac) pauses and goes on, also while you write; outside a text field Space or Esc stops. In a conversation the microphone is closed while the voice is paused.

## Speech providers

Two ordered lists choose who turns your voice into text and who speaks updates. The first one in a list is tried first; when it is at its limit, refuses its key or does not answer, the next one is used by itself, and you get one short notice (and another when the first one works again).

**Settings › Voice** has three steps. *1 Connect a provider*: a tab each for OpenRouter, OpenAI and Custom with its key, its address (Reset goes back to the default) and Test connection, which is free and counts the models for speech to text, text to speech, live, realtime and other. *2 Try it*: pick a provider, a model and a voice, see the price, then record, upload or type; trying changes nothing until you press Use this. *3 Use it*: who listens, who speaks, who takes over when one fails, live words and the spoken language. A provider you choose filters every list under it. Everything else is under More voice settings.

**Automatic order** (`speech.auto`, on by default, also on an existing install). Every provider that can listen or speak is in the list, best first, from the last 7 days of use at the address and with the key it has now (calls at an earlier address or with another key count for costs only): a provider that failed more than 1 in 5 of at least 3 calls goes last; then your own speech server before paid ones (OpenRouter, OpenAI); then the faster one (in half-second steps); then the default order. A provider with no key, one that is cooling down or whose key was refused is still skipped when it is its turn. Your own lists below are kept as "My order" and are used once Automatic is off; arranging the order by hand in Settings › Voice › If one fails turns Automatic off, and one tap on Automatic turns it back on. With My order, a provider missing from a list is off for that role.

| Key | Default | Meaning |
| --- | --- | --- |
| `speech.auto` | `true` | Pick the order automatically. `false` uses `speech.listen` and `speech.speak` as saved. Owner only. |
| `speech.listen` | `["openrouter","openai"]` | My order for listening (voice to text). Used when `speech.auto` is `false`. Owner only. |
| `speech.speak` | `["server","openrouter","openai"]` | My order for speaking. `server` is the speech server of [Manager voice](#manager-voice) (`voice.baseUrl`, its key). Used when `speech.auto` is `false`. Owner only. |
| `speech.primary.listen`, `speech.primary.speak` | none | First choice for the role (`openai`, `openrouter` or `server`); none = Automatic. It goes before the list above, which still takes over when it fails. Owner only. |
| `speech.baseUrls.{openai,openrouter}` | `https://api.openai.com/v1`, `https://openrouter.ai/api/v1` | Where the provider is called; its key and your audio go there and nowhere else. https only (http for localhost); redirects are not followed; an address that can't be used gets no request, never the default instead. Custom's address is `voice.baseUrl`. Owner only. |
| `speech.models.listen.{openai,openrouter,server}`, `speech.models.speak.{openai,openrouter}` | `auto` | The model a provider uses; `auto` = the recommended one (the cheapest that understands or speaks your language). Custom listens only when its model is set. Owner only. |
| `speech.voices.{openai,openrouter}` | `auto` | The speaking voice; `auto` = one in the spoken language. Owner only. |
| `speech.customOpen` | `false` | Custom needs no key: no Authorization header is sent. Owner only. |
| `speech.live` | `browser` | Who writes your words while you speak: `browser` (free), `openai` (paid, see below) or `server` (the live model your Custom server lists). Owner only. |
| `speech.monthlyCapUsd` | `10` | The most live voice sessions may cost per calendar month, in USD (0 to 1000; 0 = none), OpenAI and Custom together. The text of a recording also waits once live sessions and recordings together reach it. Owner only. |

**Live words by OpenAI.** With `speech.live` set to `openai` (and `speech.livePreview` on), the chat mic and the conversation mic show your words from OpenAI's live transcription, with your OpenAI key, at about $0.017 a minute of speech. Your voice goes from this page to claude-manager on this computer and from there to OpenAI; the key never leaves this computer. Only speech is sent: nothing goes out while nobody talks, a minute of quiet or ten minutes closes the session, and speaking again opens a new one. When the live text covers everything you said, it is the message; otherwise the recording is written down by your listening provider as always. Without a key, at the monthly cap or on any other problem you are told once why, the recording goes on, and the words come the usual way. It works only in the dashboard on this computer or through your own ssh tunnel, one session at a time. The cost is written to the usage ledger while you talk and counts in the month's spend, not as listening.

**Custom** is the speech server of [Manager voice](#manager-voice) under a new name: its address stays `voice.baseUrl`, its key `tts-token`, and its speaking model and voice stay `voice.model` and `voice.voice`, so nothing moves. It can also listen once you name its listening model. With none of these keys set, everything works as before.

**An OpenAI key behind your own proxy.** Put the proxy's address and key under Custom. What a model does comes from the server's own list where it says so; otherwise OpenAI's models are known by their exact id, also as `openai/<id>`, then a name such as `whisper` or `tts` decides, and anything else is "Unknown". Text, image and embedding models are not counted. When the model is known not to have the saved voice (such as `F1` with `tts-1`), a voice it has speaks instead and Settings names that one; `voice.voice` stays as saved. OpenAI's models get the request fields OpenAI takes; a server with its own models is asked as before. When the list has a model for it, Live words and the realtime trial offer your server by name: your voice then goes to that address (over `wss` for an `https` address) with that key, and nowhere else. No price is shown as your server's, but the monthly cap counts these sessions at OpenAI's price. If Test connection finds no voice model, turn the voice models on at the proxy (for example `gpt-transcribe`, `tts-1`, `gpt-realtime-2.1-mini`) and test again. A proxy that lists a live model but doesn't pass WebSocket connections on is told to you as that.

**Groq is no longer supported.** It is dropped from saved orders and choices when they are read. Voice goes on with another provider that has a key; without one, Settings › Voice says "Groq is no longer supported. Add an OpenAI or OpenRouter key." The old key (`speech-key-groq`) stays in the secret vault until you remove it, and is never sent to anyone.

**Models and prices.** Each provider's models are read live and kept for a day (a week as a fallback when the provider stops answering): OpenRouter's list with its prices (it answers even without a key), OpenAI's list priced from OpenAI's published price list, and Custom's own list. What a model does (listen, speak, live transcription, realtime conversation, other) comes from the provider's own list where it says so, for OpenAI's models from a built-in table, and is otherwise "unknown" (Custom: see above). OpenAI has announced that its speaking models stop on 2027-01-06. A price that can't be read is shown as "Price not listed", never guessed. Trying a model in Settings costs what it says; tries count in the month's spend but not in the automatic order or a provider's health.

The usage ledger (`<appDir>/speech/usage.jsonl`) also notes how long each call took, which feeds the automatic order and the "typical" time on each provider. Checking the keys (Test everything) asks each provider with a key for its model list, which costs nothing and writes no usage; for the speech server it proves the server answers, not that it takes the key.

OpenAI and OpenRouter each need their own key, kept in the secret vault (`speech-key-openai`, `speech-key-openrouter`); agents can't read them.

**Telegram voice notes.** Send a voice note to the bot and it is turned into text and goes to the manager like a message you typed. The bot first answers "Heard: …" so you can spot a mistake. Notes up to 10 minutes and 20 MB are read. The answers come back as text; the bot never sends voice notes. A spoken command (such as "/stop") is never run; it is sent as text. A spoken push order still waits for your Confirm. A forwarded voice note is someone else's words: it is sent as forwarded and never switches voice replies or counts as your order. Without a listening key the bot says which key to add.

**Conversation mic.** Conversation, in the menu of the voice button in a manager chat, starts a spoken conversation: it listens, sends what you said (after about 1.5 seconds of silence) as a dictated message, waits for the manager, reads the reply aloud in this tab, then listens again. The state shows beside the button ("Listening…", "Hearing you…", "Sending…", "Waiting for the reply…", "Speaking…"). The microphone is closed while the reply plays, and the plain mic is off during a conversation. It ends when you click the button again, press Esc (the manager's turn keeps running), say only an end word ("stop", "selesai", "berhenti", "sudah", "udahan", "cukup", "pakai teks", "text only", "end conversation", "that's all"; nothing is sent; "stop the build" is sent as a normal message), switch to another tab, leave the chat, stay quiet for 2 minutes, or after an hour. It needs a listening key and the speech key; without one, it says voice isn't set up yet and links to the setting. If voice replies were off before the conversation, they are off again after it. A reply that is never read out (for example past the hourly limit) shows "The reply was not read out. Your turn." after 30 seconds.

## Finding Claude Code

Every part of claude-manager (chats and managers, the connection test, sign-in, plugins, `doctor`, the Update button, `setup status` for the app) finds `claude` the same way, in this order:

1. `claudePath` from config.json;
2. `CLAUDE_MANAGER_CLAUDE_BIN`;
3. `PATH`;
4. the usual install folders: `~/.local/bin` (the official installer), `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`, and `$npm_config_prefix/bin` when that is set.

On Windows the same order applies, with `claude.exe` (any `PATHEXT` extension) in these folders: `%USERPROFILE%\.local\bin` (the native installer), `%LOCALAPPDATA%\Microsoft\WinGet\Links`, `%APPDATA%\npm` and `%npm_config_prefix%`. npm's `claude.cmd` can't be started without a shell: claude-manager uses the `claude.exe` next to it (or in its `node_modules\@anthropic-ai\claude-code\bin`) when there is one, and otherwise reports it as not found. Install the native one (`irm https://claude.ai/install.ps1 | iex`) or set `claudePath` to its `claude.exe`.

A set `claudePath` or `CLAUDE_MANAGER_CLAUDE_BIN` is final: when nothing runs there, Claude Code reads as not found rather than another install being used. The answer is reused for 5 seconds at most, so a Claude Code installed later is picked up by the running host without a restart. Chats get the absolute path, with its folder on their `PATH` (first for the install folders above, last for any other folder).

The service (`service install`) writes these folders into its `PATH` even when they do not exist yet, since an app opened from the Dock passes only `/usr/bin:/bin:/usr/sbin:/sbin`. `setup repair` (run by the app at every launch) appends the missing ones to the PATH of a service written without them and reloads it; the rest of that service's environment is kept as it was.

Settings, Claude Code (`#/settings/claude-code`) shows where Claude Code was found and its version, with **Use a custom path…** and **Reset to automatic**. When it is not found, the "Claude Code not found" and "host is not running" cards show the path field and **Find again**. Setting the path from the page works only on the computer that runs claude-manager, and not in read-only mode.

## Connections (several tokens with failover)

Settings, Claude (`#/settings/claude`), Connections is an ordered list of the tokens chats started from claude-manager use: a name, a base URL, a token and an optional expiry date per entry. The list lives in `claude-connection.json` under the app folder (mode 0600), read and written from the dashboard only; an agent that touches it is asked or denied. Tokens are write-only: the page and `claude-manager connection list` show only a fingerprint such as `…abcd·1a2b3c4d` (the last 4 characters and a short hash), never the value. Every change keeps a backup (the last 5; Backups, Restore on the card). Only for chats started from claude-manager; Claude in your terminal is unchanged.

**API type and models.** Paste a base URL and a token and the form checks the URL by itself (a short wait after you stop typing, and when you open Edit): it sends an empty request and lists the models, so no tokens are spent. It sets **API type** to Anthropic or OpenAI-compatible, fixes the base URL to the prefix that answered (for example `/v1`), and for the OpenAI type fills **Model for heavy work / normal work / light work** (opus, sonnet, haiku) from the provider's list. You can change any of them; the suggestions are saved as they are, so nothing else is needed. If it cannot tell, choose the type yourself. A non-Claude model runs through a built-in translator; thinking, web search and prompt caching are reduced. The check uses the saved token only while the host of the URL is unchanged. `claude-manager connection list` has an API column and `--json` shows `api` and `models`. Security: detection is the owner's (an agent gets 403) and no response or log carries a token.

**Images and price on each row.** A row shows what its heavy-work (opus) model can do with images: **Reads images** when it can, **No images** in red when it cannot (a turn with an image then skips that connection while another one can read images), and no badge while it is not known yet (unknown counts as capable). The Claude login and `api.anthropic.com` are always capable; other entries are read from the provider's model list or checked with one tiny test call per model, kept in `host/connection.caps.json` and reset by a new token or model map. A row with a mapped non-Claude model also shows a rough price such as "≈ $0.28 / $0.42 per 1M tokens (estimate)" for that model, input and output. Prices are estimates from public list prices, not a bill: a proxy may charge differently; Claude login and Claude-model entries show no price.

**Learned size limit.** An OpenAI-type connection has no declared context size, so claude-manager learns it from the provider's own answers. When the provider rejects a prompt as too large (413, or a 400/422/429 that names the context or token size), the size is stored per connection, token and model in `connection.limits.json` in the host folder. From then on chats on that connection start with `CLAUDE_CODE_AUTO_COMPACT_WINDOW` set to 85% of the smallest recent rejected size (at least 100000, and only for a rejection under 7 days old), so Claude Code compacts before the provider fails. Your own `CLAUDE_CODE_AUTO_COMPACT_WINDOW` always wins. The window reaches a chat at its next start. As a backstop, for 24 hours a request at or over a rejected size is refused at once with "prompt is too long" instead of being sent; a bigger prompt that succeeds clears the limit. Nothing needs setting up.

**Tool cap and the model that answered.** Some providers accept only a limited number of tools; the gateway then keeps the most useful ones and tells the model which were left out (the host log names them, once per set). The model that answered is the provider's own model name, so cost is priced on it, not on the Claude name the chat asked for.

This is meant for your own proxy tokens and API keys. Rotating several Claude subscription accounts to get around usage limits may break Anthropic's terms; the Claude login is not in the list unless you add it.

**Modes.** Auto uses the first healthy entry from the top. Manual prefers the entry you pick; if it fails, claude-manager still fails over to the next healthy one and tells you, so work does not stop.

**Health comes from real errors only.** 402 (no balance left) marks an entry "No balance left" at once; it is checked again like a rejected one, so a top-up is enough. 401/403 (authentication or permission errors) mark an entry rejected, unless one check call through it right away goes through (then the turn just runs again). If that chat is refused again while the check still goes through, its model is likely not available on that entry: the entry is not marked, but that chat moves to another entry (which becomes current, so new and restarted chats start there too), or waits with one alert, until the token changes, your Test of the entry goes through, or a turn of that chat works there. A rejected entry gets one cheap real call after 1, 2 and 5 minutes, then every 10, and an ok clears the mark on it and on every entry with the same token; replacing its token clears it at once. A usage-limit or 429 error that persists after one short retry on the same connection marks it exhausted until the reset time the error gives (otherwise a 5, 15, then 60 minute backoff); while a chat waits because no entry is usable, it is also checked early, after 1, 2 and 5 minutes, then every 10. A 5xx, a timeout or a proxy that is down is retried on the same connection first (Claude Code's own retries, then one resend of the turn); if that fails too, the chat moves to another connection with a different token. A network error never marks anything; a 5xx marks the entry exhausted only the second time it does this. An expiry date only warns (from 3 days before, once a day); it never disables an entry.

**Failover.** When the connection a chat uses fails, claude-manager restarts that session with the next healthy entry, resumes the same conversation and, if the last message was not accepted yet, sends it again once. Workers move with their manager. The current connection is sticky: a session stays on its new connection until that one fails or you pick another, and new chats start on the same current connection. It does not flip back while the higher entry is still down, but once the top entry (your **Preferred** first in Manual mode) works again on a real call, every chat returns to it after its current turn; this is logged as "back-to-primary" in Failover history and as a "Kembali ke <name>." notice on Telegram. A connection you picked yourself with **Switch now** is kept until it fails or you pick another. On a failure the next entry is picked from the top; entries with the same token as the failed one and rejected entries are skipped, and an exhausted one is used only once its reset time has passed. Only registered entries are ever used, never an environment token, a project secret or a settings env value. If every entry is unusable, chats wait for the earliest reset or the next recheck of a rejected entry, resume by themselves when one works, and you get a loud notification.

**You are told about every switch.** Each switch, rejected token and "all exhausted" is notified (and reported by a node to its laptop), naming from and to by name and fingerprint, the cause, the machine, and which managers and workers moved. The card's Failover history lists the last 50 (`claude-connection.history.jsonl`, the last 500 kept). When every connection is out, one plain alert (notification, Telegram and, on a node, a report) gives the cause (rejected token, empty balance, rate limit until HH:MM, or network) and the one thing you can do; the same cause is not alerted again for 6 hours, also across a host restart (`host/connection.alerts.json`). When a connection works again and the parked chats resume, one "kembali normal" note follows. Two entries that are the same account show "Same account as <name>: not a backup." on the card.

**Settings env.** `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` can no longer be set in a settings file's `env`, because they would override the list and failover could not work. An existing one is shown masked with **Move to Connections**, which imports it into the list after a confirm; nothing is deleted silently.

**Upgrading from the single connection.** The old file (Claude account, or Custom API with one base URL and token) is read as it is on first use: a custom connection becomes an entry named "Default", an account connection becomes a Claude login entry. Nothing is rewritten until you save, and the old file is copied into the backups first. The routes `/api/claude/connection*` are replaced by `/api/claude/connections*`.

## pricing.json

`~/.claude-manager/pricing.json` maps a model ID to rates in USD per million tokens, in the same shape as Claude Code's price cache:

```json
{
  "claude-sonnet-5-5": {
    "inputTokens": 2, "outputTokens": 10,
    "promptCacheWriteTokens": 2.5, "promptCacheWrite1hTokens": 4, "promptCacheReadTokens": 0.1
  }
}
```

Prices come from built-in defaults, then Claude Code's local price cache, then this file. The last source wins for each model ID. Costs are recomputed when prices change.
