# Obscura and our browser's speed (T-2019)

Measured 2026-12-27 on an M1 Mac with 8 GB. Obscura 0.2.9 (checksum matches the release) ran in a macOS sandbox without
access to the home folder. One run per page unless noted, so treat the numbers as rough.

## Answer

Don't replace Chrome with Obscura. Our slowness is mostly two habits of our own, and both can be fixed on Chrome:
opening a page waits for every ad to finish, and agents' browsers load all ads and trackers.

## Time and memory

| Page | Ours, new profile | Ours, 15 ad and tracker patterns blocked | Obscura `fetch`, defaults |
| --- | --- | --- | --- |
| detik.com | 9.8 s, 2.9 GB | 8.5 s, 1.5 GB | 33 s, no text |
| kompas.com | 25.3 s, 2.3 GB | 5.2 s, 2.0 GB | 27.7 s, 0.46 GB, text read |
| tokopedia.com | 6.3 s, 2.8 GB | 5.9 s, 2.1 GB | 8.9 s, 0.54 GB, almost no text; its picture timed out |
| Wikipedia article | 1.4-1.7 s | - | 5.0 s; 0.6-0.7 s without settling |
| Hacker News | 1.4-1.7 s | - | 2.4 s; 1.3-3.9 s without settling |
| example.com | 0.5 s | - | 1.3 s; 0.3 s without settling |

- Our memory is the sum of resident sizes of all Chrome processes, so shared memory is counted more than once. Obscura's
  is the peak of the measured process. Ours starts at 1.0 GB with one empty page.
- Ours includes the command and its page check; Obscura's includes starting the engine. Later pages share one session.
- On a separate visit detik.com's document was ready after 3.7 s while our command returned after 25.3 s: the page never
  reached its load event. 25 s is agent-browser's default timeout (`AGENT_BROWSER_DEFAULT_TIMEOUT`).

## Obscura, judged for our use

- agent-browser 0.45.1, which we already use, has an experimental `--engine obscura`. Its page lists as not supported:
  saved profiles, storage state, Chrome arguments, extensions, a visible window. We depend on profiles for logins.
- Pictures are not faithful: GitHub's file list and tabs overlap, kompas.com is mostly blank. An owner watching live, or
  an agent checking a screen, would be misled.
- The macOS program is not code-signed, and the project is eight months old with 477 open issues when read.
- Good at: small, simple, public pages, with far less memory (26-35 MB on the two smallest).

## Plan proposed

1. Return from opening a page when its document is ready and briefly settled, instead of waiting for the load event.
2. Block known ad and tracker hosts in browsers started by agents. Not in the owner's own browser unless he asks. An
   easy switch per session for the rare page that breaks.
3. Try lighter Chrome settings (fewer background services and processes) and measure before keeping any.
4. Later, optional: Obscura or Lightpanda only for reading simple public pages, falling back to Chrome.

Done when the same three news and shop pages, new profile, show the gain, and logins, live view and take over still work.
