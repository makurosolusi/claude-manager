# Faster browsers for agents (T-2019)

The owner said yes to both parts on 2026-12-27. Measurements: `docs/research/obscura-t2019.md`. Two parts, one after the
other, on branch `fix/browser-speed-t2019`.

## What is wrong

`claude-manager browser open https://www.kompas.com` as a session's first page always fails after 26 s with
"Timed out after 25000ms waiting for load state 'load'", and `openSession` closes the browser, although the document was
ready long before. In an open session `goto` takes 25 s and counts as failed.

## Facts from agent-browser 0.45.1's source

- `open`, `goto` and `navigate` always wait for the load event, at most `AGENT_BROWSER_DEFAULT_TIMEOUT` ms (default 25000).
- That variable is a live setting: the CLI passes it per command and the browser is not relaunched. The daemon remembers
  the last value sent, so a later command may inherit it.
- On timeout the exit code is not 0 and the message is one of:
  - (a) `Timed out after Nms waiting for load state 'load'`: the navigation has committed, the new document is there.
  - (b) `Timed out after Nms waiting for the page to start navigating`: the old page is still shown.
- `wait --load domcontentloaded --timeout <ms>` returns at once when the document is parsed; it takes `--observe`.
- `reload` has its own 10 s limit. Leave it.

## Part 1: stop waiting

- One shared helper (new `src/browser/browser.goto.ts`) does every page opening: `openSession`, `execVerb` for open, goto
  and navigate, and `browser.navigate.api.ts`. The logic is in one place.
- `Runner` gets an optional third argument `{ pageTimeoutMs?: number }`. `launchEnv` always sets
  `AGENT_BROWSER_DEFAULT_TIMEOUT`: 25000 for every normal call, so a remembered value never leaks; `pageTimeoutMs` when given.
- `PAGE_LOAD_MS = 5000`: the helper opens with that limit, and never sends the address a second time. A repeated GET can use
  up a one-time log-in link, and can replace what the owner opened after taking over (found in review).
  - On either timeout the navigation goes on in Chrome. The helper runs one
    `wait --fn "<expr>" --timeout 20000` in the same session, with `--observe` when the open had it. It is true when a
    document that began after our open is parsed:
    `Date.now() - performance.now() >= START && location.href !== 'about:blank' && document.readyState !== 'loading'`,
    with START = `Date.now()` taken just before the open. (The about:blank test is left out when that is the address.)
    The old page can never pass as the new one, and the whole open stays within the 25 s it always had.
  - A navigation that ends on Chrome's error page is a failure, not a success.
  - Any other error is returned as it is.
- After success through the wait the caller gets what a normal open gives: exit 0, page line, observation, and a title for
  `openSession` (`openedTitle` parses "✓ <title>"; without one, ask `get title`); under `--json` the same fields a normal
  open has. One extra short line says that parts of the page are still loading and that `wait --text <text>` helps.
- The two errors are matched by "waiting for load state" and "waiting for the page to start navigating", in one place,
  with a comment that names the version.

## Part 2: block ads and trackers

- Browsers that agents start, without a window, get Chrome's `--host-resolver-rules` with a fixed list of ad and tracker
  hosts mapped to `~NOTFOUND`. It costs no extra call and nothing per request. The owner's own browsers, visible windows
  and log-in browsers are never blocked.
- The list holds hosts that only serve ads or tracking, never a company's own site, a login, a captcha, a payment or a
  consent tool: doubleclick.net, googlesyndication.com, googletagservices.com, googleadservices.com, adservice.google.com,
  google-analytics.com, googletagmanager.com, analytics.tiktok.com, clarity.ms, scorecardresearch.com, criteo.net,
  cdn.taboola.com, trc.taboola.com, widgets.outbrain.com, a.teads.tv, adnxs.com, rubiconproject.com, pubmatic.com,
  amazon-adsystem.com, innity.net, gliastudio.com, with their subdomains where the whole domain qualifies. Not
  connect.facebook.net: it also serves the log-in button.
- Setting `browserBlockAds` (boolean, default on; defined like `browserHistoryDays`, shown in General) and `browser open --with-ads` for one session. A browser that blocks says so once,
  in one short line of the open's output, with that flag.
- Failed requests to listed hosts are neither printed nor counted as page trouble.
- Opening a listed host itself says why it failed and names `--with-ads`.

## Done when

New profile, same pages as the research: kompas.com opens as the first page; logins, live view and take over still work.
