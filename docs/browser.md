# Browser

Agents can open a real Chrome with a saved login, and you watch every one of them on the **Browser** page (`#/browser`): a live tile per browser, click one to enlarge it, **Take over** to use it yourself and **Hand back** when you are done. Several agents can browse at once. A browser an agent opens without a window is muted and stays muted when you take it over; one you start yourself keeps its sound.

It runs on [agent-browser](https://github.com/vercel-labs/agent-browser), pinned to one version and installed by claude-manager itself into `browser/bin/` (checked against a SHA-256 digest; no npm, no global install). The first `browser open` installs it.

## How an agent uses it

```bash
claude-manager browser open https://example.com --profile admin --task "read the invoice list"
claude-manager browser snapshot
claude-manager browser click <ref>
claude-manager browser close
```

- Only `http` and `https` pages open. Any other verb goes to agent-browser, with our lock check and audit line in front. A manager and its helpers share the list of browsers, so once more than one is open a command without `--session <id>` is refused and names them. `open` also takes `--agent <name>`, `--headed` (a visible window instead of headless) and `--with-ads`.
- A browser an agent opens without a window loads no ads or trackers, so pages are faster and use less memory; `open --with-ads` loads them for that session, and the `browserBlockAds` setting (Settings, General) turns blocking off. Your own browsers, visible windows and log-in browsers are never changed. Only hosts that serve nothing but ads or tracking are on the list.
- `browser close <id>` closes that one (without an id only when just one is open); `browser close --mine` closes every one of this chat, other helpers' too. Sessions are closed only by exact id.
- Agents work snapshot-first: each action (`click`, `fill`, `open`, `press`, `wait`) prints the page line and what changed, so the agent reads that instead of asking again. To wait for the page it uses `browser wait --text <text>` (or `--selector` with an optional `--state`, `--url`, `--idle`; `--timeout` is in seconds, 60 at most), not the same command in a loop: the 4th identical call with nothing changing is refused. `browser shot` is for evidence; the agent opens the saved image with Read. A `wait` that matched prints what matched and the page line.
- **Checking how a page looks:** `browser qc [<url>]` looks at the page on a phone (390 px), a tablet (820 px) and a desktop (1440 px), in light and dark, in one command. It names each fault with its element (sideways scroll, cut or covered text, weak contrast, small targets, nameless pictures and buttons, broken pictures, script errors, failed requests), says what it could not judge (its "Fine:" line names only what it did), and saves one small picture with all views that the agent opens with Read. Pictures and requests still loading when the check ends are listed as not judged, never as fine. Each fault starts with the words you can see on the page, then the element, and says when it is further down than the first screen. Layout is judged on the whole page, the picture shows the first screen. Many sites send phones another page than a narrow window gets, so when the narrow view shows a fault of layout, the address is opened once more as a real phone (a Pixel 9) in a tab of its own, and only what that phone shows is told. Most pages take 3 to 7 seconds; a heavy news page takes 10 to 12. An address is checked in a browser of its own that it closes again, so your open browsers stay as they are; add `--session <id>` to check in one of them. Without an address it checks the page that is open. Afterwards that page has its size, theme and scroll position back. One check at a time runs in a browser. When you take over the window during a check, nothing more is measured: it only puts size, theme and tab back. `--sizes phone,desktop` and `--theme light|dark|both` narrow it, `--no-picture` leaves the picture out, `--json` gives the raw findings.
- A browser without a window starts lean: no extensions and none of Chrome's background services, so it uses about a fifth less memory and half the processor time while idle; pages look the same. Visible windows start as before.
- `browser scroll down --slow` scrolls a page (or the given pixels) in six small steps over about 2 s and prints the scroll position after each step.
- **Managers without a shell (Central):** the MCP tool `browser_page` does the same steps: `look` (address, title, scroll position and the snapshot with refs), `scroll` (`dir` up or down, `amount` page, half or pixels, `slow`), `click` (a ref or the element's name), `type` (a ref or the focused field, `submit` presses Enter) and `key` (Enter, Tab, Escape, PageDown, PageUp, Space). Each step runs exactly like the CLI verb, and each answer says what changed (address and scroll position before and after) or why not: "the owner holds this browser now", a held risky click ("held: waiting for the owner's yes"), "session closed" or "no such element". Password and secret fields are refused. It works on the manager's own browser, or on one you started and handed to it: while you hold a browser (**Take over**) only `look` works; **Hand back** lets it act. It never uses your keyboard in the live view.
- Agents never call agent-browser directly and never touch its live-view port.
- While you hold a browser, read-only verbs (`snapshot`, `get`, `screenshot`) still work; anything else exits with code 75, "Owner has control of <id>. Run `browser wait`, then snapshot again." `browser wait` returns when you hand back (10 minutes at most). The next command then says how long you used it and which page it is on.
- `browser list` shows open sessions, `browser shot` saves a screenshot under `browser/shots/`; `claude-manager telegram photo` can send it from there with no setup (the `telegram.screenshotDefaults` setting).
- **Recording:** `browser record [--seconds N] [--session id]` records the page for 10 seconds by default and saves a `.webm` under `browser/shots/` (agent-browser writes it itself, so no ffmpeg or other tool is needed). It prints the path, size and length. An agent may raise the length with `--seconds` up to 30; from 31 up to 120 it must add `--owner-ordered "<your words, quoted>"`, which is written to the audit log and the decision log. The enlarged view has a **Record** button with a length picker (5, 10 default, 30 or 60 s; your click is the order) and, when the clip is saved, a link to it. Recording needs you not to hold the browser when an agent runs it (like any action verb, it exits 75 otherwise).
- **Sending a recording:** `claude-manager telegram video <path>` (the `telegram_video` tool) sends an mp4, webm, gif or webp from the same folders as a photo, as a video (a gif or webp as an animation), up to the Telegram bot limit of 50 MB. Main manager session only; the caption is masked for secrets; it follows the same Telegram screenshots setting as a photo (send at once by default, or Ask me first) and shares its 30 an hour.
- Files: `browser upload <selector> <file...>` puts files into a file input (a click on the page's choose-file button opens nothing for an agent). What a page downloads goes to the session's own folder, never your `~/Downloads`; `browser downloads [--session id] [--json]` lists it, newest first, with absolute paths the agent can read. Only the session's own agent (or you) can list it.
- The guide for agents is `claude-manager guide browser`, and the same rules are in the claude-manager skill.

The Workspace has a **Browser** tab too, with a switch between **My app** and **Agent session**. Agent session shows the live view of an agent's browser beside the chat, with a session menu, take control and the steps.

## Live and History

The Browser page has two tabs, **Live** and **History**. The line under the title says where things stand: who needs you, how many browsers are open and how much room is left. If the list can't be refreshed for more than 2 minutes, the line says when it was last checked instead. A device that may only look says "This device can look, but not open or remove."

- **Live**: at the top, one field to open a browser (below), then one card per open browser. A card shows the live picture, the page title and where the page is (this machine reads "local app :5895/login" instead of `127.0.0.1`), the manager driving it (its animal, call name and project, or "You" for your own browser), the task, the state and how long it has been open (a ticking clock). Below that: the agent's last step, the profile, and **Take over** when the agent asks for you, plus the end button, which asks first. Click the picture for the big view. A browser started outside claude-manager is marked **Watch only**: close it where it was opened.
- Under the cards: **Worth doing** (leftover profiles of 10 MB or more together, with **Move to Trash**, or a session that failed in the last day with **See what happened**), **Pick up where it stopped** (recent pages with **Open again**, and **All history**) and **Profiles** (below).
- **History**: every session, closed ones too, grouped by day (Today, Yesterday, then the date). Each row has an outcome pill (**Completed**, **Failed**, **Stopped** for one closed by the idle timer or the browser cap, or **Open now**), the driver, the first page, the number of steps and how long it ran. Filter by **Manager**, **Project** (every manager of that project), **Outcome** and dates. Click a row to see its steps as sentences ("Clicked 'Sign in'", "Waited for text 'Login' — timed out after 25 s") with a picture of each page where one was saved; click a picture to see it large. A failed session opens with a red note on why and on which page.
- On a phone the cards stack in one column, the filters fold behind **Filters (n)**, and a picked session opens full screen with **Back to sessions**.
- Sessions saved before this version have no driver recorded: they show the agent's persona name and the generic step wording, and a Manager or Project filter does not match them.

## The big view

The enlarged view has a normal browser toolbar: **Back**, **Forward**, **Reload** (a spinner shows while the page loads) and an address bar with the current address. Type an address and press Enter; a bare host such as `example.com` gets `https://`, and anything other than http or https is refused. Escape puts the current address back. The toolbar works only while you hold the browser (**Take over** first); otherwise it is read-only and shows host and path. A refused navigation shows its reason under the bar for a few seconds. Right click reaches the page (no menu of ours). With the picture focused: Alt+Left is back, Alt+Right forward, Cmd/Ctrl+R reload and Cmd/Ctrl+L the address bar (Cmd on a Mac, Ctrl elsewhere); they do not reach the dashboard.

Above the address bar is a **tab strip**: click a tab to show it, **×** to close it, **+** for a new tab. A page that opens a popup or a `target=_blank` link gets a new tab, and the view switches to it. Like the toolbar, the strip only works while you hold the browser.

When the page asks a question (a `confirm`, a `prompt` or a "leave this page?" message), it shows over the picture with **OK** and **Cancel**, and a text field for a prompt. The text is shown as plain text. The page is frozen until it is answered, so the picture stays as the last frame; a plain `alert` is accepted by itself. **Cmd/Ctrl+C** copies the page's selected text to your clipboard (the key itself does not reach the page; with nothing selected your clipboard is left alone, and a short note shows if the copy fails). When the page opens a file chooser, a box asks for files while you hold the browser: **Choose files…** opens your computer's picker (or drop files on the box), **Cancel** gives up. Up to 20 files and 50 MB together; a single-file chooser takes one. A **Downloads (n)** button appears in the toolbar once the page has downloaded something; it lists the files, and each name saves one. Typing with an input method (Japanese, Chinese, Korean and so on) inserts the finished text. Sideways scrolling works with a trackpad, and Shift+wheel scrolls sideways with a mouse. While you hold the browser, the page is resized to fit the size of the view (width 500 to 1440, height 300 to 900) a moment after you resize your window.

## Browsers you start

On the Browser page, type an address or words to search in **Search or type an address**, pick a profile (**New profile…** creates one) and press **Open** or Enter. An empty field opens Google, and `/` jumps to the field. The chips under it reopen recent and often visited pages. Its tile says "started by you", you hold it from the start, and it is not handed back by itself. Close it when you are done. If nobody uses it for 15 minutes and no agent is attached, it is closed; it does not count as unused while a tile or the enlarged view of it is open. It counts toward the browser cap, and a full cap refuses it and lists the open ids, without closing an agent's browser; **Close your idle one** makes room.

To let an agent help, give it the session id (`b-owner-1`, say). The first agent that runs a command with `--session <id>` attaches; any other agent is refused, and no agent can close it. While you hold it, the agent can only read (`snapshot`, `get`, `screenshot`); anything else exits 75 as above. It can ask for you with `needs-you` and wait. Click **Hand back** to let it drive, **Take over** to take it back.

To log in to a profile, choose **Log in** in its "⋯" menu under **Profiles**, then press **Open**. Log in by hand in the view, then press **Done**. The browser closes and the profile records the login time. It is refused while another browser uses the profile, because the login would land in a copy and be lost. Some sites refuse a login in a browser without a window; `claude-manager browser login <profile>` (below) opens a visible window instead.

## When a page needs you

On a CAPTCHA, a "verify you are human" page or a login wall, the agent runs `browser needs-you "why"` and then `browser wait`; agents never try to solve a CAPTCHA themselves. After `open` and any action that may load a page, claude-manager also checks the page for the usual checks (the reCAPTCHA, hCaptcha and Cloudflare challenge addresses, and titles such as "Just a moment..." or "verify you are human") and does the same on its own, once per page. A page that only talks about CAPTCHAs is not flagged.

For each such state you get one dashboard notice, linking to the session on the Browser page, and one Telegram message. Telegram treats it like a permission question: it is sent only when Telegram is on and the "questions" kind is selected, it is urgent so quiet hours do not hold it back, and it is not sent while you have the agent's manager open in the dashboard unless AFK is on. At most 5 Telegram alerts per agent go out in an hour; past that, only the dashboard notice shows them. The tile shows **Needs you: <reason>** and a **Take over** button. When you hand back, the mark clears, its notice goes away and the agent's `browser wait` returns. If the host is not running, the tile still shows it and the next `needs-you` tells you.

A click that could log in, pay, send or delete, or typing into a password field, also waits. The big view asks **May I click …?** Press **Yes** (**Yes, delete** for a deletion) or **No**. Only you can answer: an agent cannot, from the dashboard, with a command or by editing a file. Your yes works once, within 2 minutes, for that action on the site you were shown. While a question waits, the browser's card shows **Answer** instead of **Take over**, and the question is also in "Needs you" and in the panel beside the chat. A click you ordered in your own message to that chat ("delete the old drafts on that page") runs without this question, and the history says **You had ordered it**. An order for one thing counts once; an order for all of them counts until each is done. After your **No** only a newer message of yours can order that click again, also in a new browser session. A long text you pasted is not read as your order. Paying and moving money (also **Top up**, **Transfer**, **Withdraw**, **Place order**), a page that names an amount of money (unless the click deletes, publishes or signs in or out) and password fields always ask, and every risky click asks when your choice on the Hands-free page is not the default one.

```bash
claude-manager browser needs-you "a CAPTCHA on the login page"
claude-manager browser wait
```

## Camera, microphone and other site permissions

A browser without a window has no permission question of its own: Chrome would refuse the page and tell nobody. So claude-manager asks you, and only you can answer. When a page wants the camera, the microphone, the location, notifications or to read the clipboard, the page waits and a question shows over the live view: which site, what it wants, and

- **Allow**: remembered for this site and this profile;
- **Allow once**: until that page is left, reloaded or closed; never kept;
- **Block**: remembered too; the site does not ask again.

In an agent's browser, a site that wants to send notifications, know the location or read the clipboard is told no by itself and the page goes on: you are not asked or told. Nothing is remembered for the site, and the history gets one line per page. A remembered **Allow** works as usual. One exception: while another tab of the site holds your **Allow once** for the same thing, you are asked, because letting the page go on would give it that permission too.

For the camera and the microphone, an agent's browser also goes to "Needs you" (tile, notice, Telegram, as above). Nothing is allowed by itself, and agents cannot answer: the route refuses them, and so are the launch flags and commands that would get around it (what is left: the debugging port and the file itself, see Safety rules). While an agent's browser shows this dashboard, or did in the last 10 seconds, nothing can be allowed from the dashboard at all, because that agent could press the button; take that browser over or close it first. **Site permissions** (in the big view's toolbar and in the session menu of the Workspace's Browser tab) lists what is remembered for the profile, to change or forget.

**Whose camera?** The browser runs on the computer claude-manager runs on, so a site gets that computer's camera, microphone and location, not those of the phone or laptop you are looking from. The question names the computer.

**When macOS says no.** macOS has its own switch on top. If the site is allowed but the computer refuses or does not answer within 6 seconds, the view says so: "macOS has not allowed Chrome to use the camera on <computer>: System Settings › Privacy & Security › Camera." macOS holds the program that started Chrome responsible, so the switch may be listed as **claude-manager** instead of Chrome. claude-manager never clicks a macOS question; answer it on that computer's screen.

Limits: only `https` pages and `localhost` can use these at all (Chrome's rule). It works while the dashboard runs; without it a page is refused after 10 seconds, and nothing allowed stays allowed. A browser without a window does not show a site's notifications on the screen. Screen sharing is not covered. A visible window (`browser open --headed`, `browser login`) asks in the window itself.

## Profiles and logins

A profile is a named Chrome folder (`browser/profiles/<name>/`, names `[a-z0-9][a-z0-9_-]`, up to 32 characters). Log in once by hand, with **Log in** on the Browser page (above) or in a visible window from the terminal:

```bash
claude-manager browser login admin https://example.com   # opens a visible window; log in, then close it
claude-manager browser profiles                          # list, note, rm
```

On Linux with no display (a VPS) `browser login` runs the browser headless instead: it prints the Browser page link of that session, you log in in the live view and press **Done**, and the command confirms the saved profile. It gives up after `--timeout` minutes (default 15) and closes only that session. `--headed` and `--headless` override the detection.

The **Profiles** list on the Browser page has **Open** on each row, and a "⋯" menu with **Log in**, **Site permissions**, **Edit note** (off in privacy mode), **Show its history** and **Move to Trash**. A profile in use can't be moved. A profile in the Trash keeps its logins and can be restored for 7 days: press **Undo** right after, or use **Restore** in the Trash on the [Machine page](dashboard.md#the-machine-page). If the name is taken by then, it comes back as `<name>-restored` and the page says so; nothing is overwritten. The Machine page's **Empty Trash** suggestion leaves profiles where they are; **Empty Trash** or deleting a batch in its Disk section removes them too, and the question says so.

A profile looks like a leftover when it has not been used for 3 days, has no login recorded and no note, and you never used it. `default`, the video panel's profile, a profile in use and one claude-manager does not track are never called leftovers.

Cookies and logins stay in the profile and are reused by later sessions. Passwords are never stored by claude-manager.

One Chrome can use a profile at a time. When a profile is busy, a new session works on a **copy** (the tile says "admin (copy)"), deleted when that session closes. The caveat: Chrome writes cookies lazily, so a login made less than about 35 seconds before the copy may be missing from it.

## Secrets

An agent that must type a password uses the secret path, so the value is on no command line (`ps` shows argv), in no audit line, session file, log, dashboard API or error text:

```bash
claude-manager secret exec site-pw --env PW -- claude-manager browser fill @e3 --secret-env PW
printf %s "$VALUE" | claude-manager browser type @e3 --secret-stdin   # the value from stdin instead
```

- `fill` and `type` hand their text to agent-browser on its standard input (through `batch`), never as an argument. This holds for plain text too.
- Whatever agent-browser prints back is scrubbed: the secret, and any typed text of 4+ characters, shows as `***`. On a password field (checked with `get attr type`) all typed text is masked and the agent is warned to use `--secret-env`.
- The audit line says `fill ... secret` and nothing more. Limits: the agent's own `claude-manager browser fill @e3 hunter2` is visible in `ps` for its short life, and `get value` on a field reads the page back. Keep passwords out of agents' hands with `secret exec`.

## Staying undetected

Chrome is the real Google Chrome on your machine (macOS: `/Applications/Google Chrome.app`; Linux: `google-chrome-stable`, `google-chrome`, `chromium` or `chromium-browser`), started with the automation flag off, a native user agent and a 1440x900 screen. Without Chrome the browser still starts but stealth is off and `doctor` warns.

`claude-manager browser check` visits three robot-detection pages (bot.sannysoft.com, CreepJS, BrowserScan) and saves screenshots; nothing is scored by the command. It never runs by itself. Reference scores from the build tested (Chrome 159, agent-browser 0.45.1, macOS): sannysoft 0 failed, CreepJS 0% headless (31% "like headless"), BrowserScan "Normal", the same headless and headed. Scores drift as Chrome updates; run `check` again after one.

## On a Linux server

A VPS has no Chrome and often lacks the libraries Chrome needs. `claude-manager browser install --with-deps` (run it yourself, not from an agent) runs the pinned agent-browser's own `install --with-deps`: it downloads Chrome for Testing and installs the system libraries through the package manager, as root or with sudo (agent-browser 0.45.1 documents this in `install --help`). There is no way to install those libraries without root, so if it fails, ask an admin to run the command it prints. `claude-manager doctor` has a Server section on Linux (headless, ssh or container, RAM, swap, root, how many workers fit now).

## Doctor rows

`claude-manager doctor` has a Browser section: agent-browser installed and equal to the pin, Chrome found (with version), profile folder writable, whether logins persist across restarts (a small local test page sets a cookie, the browser closes, reopens and reads it back), and the age of the last `check`.

## Where things live

All under `~/.claude-manager/browser/`: `bin/` (the pinned binary), `sessions/` (one JSON file per open browser), `profiles/` (Chrome folders, `.clones/` for copies), `profiles.json` (notes, no secrets), `permissions.json` (what sites may use, per profile), `shots/` (screenshots, swept after 7 days), `downloads/<session id>/` (what that browser's pages downloaded, plus the files you gave its file choosers in a hidden folder; private to you, removed 7 days after the browser closed), `detection.json` (last check).

The dashboard reads them through owner-only routes (agents are refused, the dashboard token is needed): `GET /api/browser/sessions/:id/downloads` (`[{name, size, mtime}]`, newest first, `?limit=` 1-200), `GET /api/browser/sessions/:id/downloads/:name` (the file, as an attachment), and `POST /api/browser/sessions/:id/upload` (multipart field `files`, up to 20 files and 50 MB; answers the page's open file chooser with `{ok, error?}`). On the live socket, `bchooser {id, multiple}` / `{id, closed: true}` and `bdownloads {id, count}` go to viewers who may drive; `bchooser {id, cancel: true}` gives a chooser up. `claude-manager uninstall --purge-data` removes all of it with the rest of `~/.claude-manager`; a plain `uninstall` leaves it.

## Safety rules

- We only close sessions we started, by exact session id (`agent-browser --session <id> close`) or a recorded daemon pid whose command line still says agent-browser. Never `pkill`, `killall` or name patterns; your own Chrome is never touched.
- Browsers idle for 15 minutes with you not in control, or whose live view is gone, are closed. A browser you started with no agent attached is closed after 15 idle minutes even while you hold it.
- Every action writes one audit line (verb, session, profile, page host and path). Typed text is never logged.
- Only the dashboard talks to the live-view port, and only while someone is watching. Input from the page is accepted only while you hold control, and not from a paired device unless `terminalInput` allows it.
- Chrome's debugging port: each browser also listens on a random port on 127.0.0.1 that gives full control of it without a password, to any program on this machine, under any user account. agent-browser offers no other way to talk to Chrome yet. Programs under your own account can already read the profile folders, so on a machine only you use this adds nothing. Agents are refused the commands that hand out or use that port (`get cdp-url`, `connect`, `--cdp`, `inspect`, and agent-browser's own `dashboard`). If other people log in to this machine with their own accounts, do not use the browser there.
- Site permissions are a file too, `browser/permissions.json`. An "allow" written into it gives a site the camera or microphone the next time a browser of that profile opens, without asking you. So no agent writes it, with protection on or off: a file edit, or a shell command that names the file to write, move or delete it, is refused; reading is free. Not covered: the check reads the command, so a script file or a path built while it runs is not seen. **Site permissions** in the big view shows what is in the file.

## Limits

- About 600 MB of memory per browser. The number of browsers is capped from this machine's memory (between 2 and 8, no setting); past it, the same agent's longest-idle browser closes, or the new one is refused and the open ids are listed.
- Linux: **unverified**. Cookie decryption and the keyring, snap Chromium and a missing display over SSH are untested; `doctor` tells you if logins do not persist.
- Windows: on hold, not supported.
- Each machine shows its own Browser page; there is no combined grid across machines yet.
