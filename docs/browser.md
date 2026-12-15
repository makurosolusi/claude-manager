# Browser

Agents can open a real Chrome with a saved login, and you watch every one of them on the **Browser** page (`#/browser`): a live tile per browser, click one to enlarge it, **Take over** to use it yourself and **Hand back** when you are done. Several agents can browse at once.

It runs on [agent-browser](https://github.com/vercel-labs/agent-browser), pinned to one version and installed by claude-manager itself into `browser/bin/` (checked against a SHA-256 digest; no npm, no global install). The first `browser open` installs it.

## How an agent uses it

```bash
claude-manager browser open https://example.com --profile admin --task "read the invoice list"
claude-manager browser snapshot
claude-manager browser click <ref>
claude-manager browser close
```

- Only `http` and `https` pages open. Any other verb goes to agent-browser, with our lock check and audit line in front. With several sessions add `--session <id>`.
- Agents never call agent-browser directly and never touch its live-view port.
- While you hold a browser, read-only verbs (`snapshot`, `get`, `screenshot`) still work; anything else exits with code 75, "Owner has control of <id>. Run `browser wait`, then snapshot again." `browser wait` returns when you hand back (10 minutes at most). The next command then says how long you used it and which page it is on.
- `browser list` shows open sessions, `browser shot` saves a screenshot under `browser/shots/`.
- The guide for agents is `claude-manager guide browser`, and the same rules are in the claude-manager skill.

## Profiles and logins

A profile is a named Chrome folder (`browser/profiles/<name>/`, names `[a-z0-9][a-z0-9_-]`, up to 32 characters). Log in once by hand:

```bash
claude-manager browser login admin https://example.com   # opens a visible window; log in, then close it
claude-manager browser profiles                          # list, note, rm
```

Cookies and logins stay in the profile and are reused by later sessions. Passwords are never stored by claude-manager.

One Chrome can use a profile at a time. When a profile is busy, a new session works on a **copy** (the tile says "admin (copy)"), deleted when that session closes. The caveat: Chrome writes cookies lazily, so a login made less than about 35 seconds before the copy may be missing from it.

## Staying undetected

Chrome is the real Google Chrome on your machine (macOS: `/Applications/Google Chrome.app`; Linux: `google-chrome-stable`, `google-chrome`, `chromium` or `chromium-browser`), started with the automation flag off, a native user agent and a 1440x900 screen. Without Chrome the browser still starts but stealth is off and `doctor` warns.

`claude-manager browser check` visits three robot-detection pages (bot.sannysoft.com, CreepJS, BrowserScan) and saves screenshots; nothing is scored by the command. It never runs by itself. Reference scores from the build tested (Chrome 159, agent-browser 0.45.1, macOS): sannysoft 0 failed, CreepJS 0% headless (31% "like headless"), BrowserScan "Normal", the same headless and headed. Scores drift as Chrome updates; run `check` again after one.

## Doctor rows

`claude-manager doctor` has a Browser section: agent-browser installed and equal to the pin, Chrome found (with version), profile folder writable, whether logins persist across restarts (a small local test page sets a cookie, the browser closes, reopens and reads it back), and the age of the last `check`.

## Where things live

All under `~/.claude-manager/browser/`: `bin/` (the pinned binary), `sessions/` (one JSON file per open browser), `profiles/` (Chrome folders, `.clones/` for copies), `profiles.json` (notes, no secrets), `shots/` (screenshots, swept after 7 days), `detection.json` (last check). `claude-manager uninstall --purge-data` removes all of it with the rest of `~/.claude-manager`; a plain `uninstall` leaves it.

## Safety rules

- We only close sessions we started, by exact session id (`agent-browser --session <id> close`) or a recorded daemon pid whose command line still says agent-browser. Never `pkill`, `killall` or name patterns; your own Chrome is never touched.
- Browsers idle for 15 minutes with you not in control, or whose live view is gone, are closed.
- Every action writes one audit line (verb, session, profile, page host and path). Typed text is never logged.
- Only the dashboard talks to the live-view port, and only while someone is watching. Input from the page is accepted only while you hold control, and not from a paired device unless `terminalInput` allows it.

## Limits

- About 600 MB of memory per browser. The number of browsers is capped from this machine's memory (between 2 and 8, no setting); past it, the same agent's longest-idle browser closes, or the new one is refused and the open ids are listed.
- Linux: **unverified**. Cookie decryption and the keyring, snap Chromium and a missing display over SSH are untested; `doctor` tells you if logins do not persist.
- Windows: on hold, not supported.
- Each machine shows its own Browser page; there is no combined grid across machines yet.
