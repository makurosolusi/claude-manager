# Personal Telegram and WhatsApp from a local dashboard: facts as of 2026-12-31

All links were accessed 2026-12-31. Confidence: **H** primary page read; **M** project issue, press, or agreeing secondary pages; **L** vendor/blog or search summary only.
Pages were read through an automatic summarizer: check exact wording at the link before relying on a quote. Ban-risk ratings are this report's judgement; no published ban rate was found.
Nothing was tested with a real account. The reading assumes an established account and messages typed by hand, one at a time.

## 1. Telegram: official ways for a third-party client on a personal account
**Short answer.** Yes. MTProto or TDLib with your own `api_id`, with QR login; or Telegram Web. Third-party logins are "under observation". No 2025-2026 ban wave against such clients was found.

- TDLib is Telegram's own library for custom clients, and Web A / Web K are official apps. [telegram.org/apps](https://telegram.org/apps), undated, H
- QR login: the client shows a `tg://login?token=` code (about 30 s), and a logged-in Telegram app scans it. [QR login](https://core.telegram.org/api/qr-login), undated, H
- "You must obtain your own api_id for your application." Users must be told it uses the Telegram API; no "Telegram" in the title; apps showing channels must keep sponsored messages; a breaching app gets 10 days to fix. [API terms](https://core.telegram.org/api/terms), undated, H
- Clause 1.5 forbids using Telegram data to train, fine-tune or deploy AI models. This matters if AI agents would read the messages. [API terms](https://core.telegram.org/api/terms), H
- "All accounts that log in using unofficial Telegram API clients are automatically put under observation"; flooding or spam means a permanent ban; appeal to recover@telegram.org. The published sample `api_id` is not for released apps (`API_ID_PUBLISHED_FLOOD`). [Obtaining api_id](https://core.telegram.org/api/obtaining_api_id), undated, H
- Open-source app: the rule is one `api_id` per **application**, and you must have your own before publishing. No text read requires one per user, and none permits or forbids committing `api_hash` to a public repository: **not found**. If the app ships one, the registering account answers for every user's behaviour (inference).
- Reported ban: new numbers banned right after login with TDLib's example app and test credentials; no reason given. [tdlib/td #3233](https://github.com/tdlib/td/issues/3233), 2025-01-31, closed 2026-01-05, M
- A bridge project warns that a brand-new account on a third-party client is treated as suspicious, and an established one is safe. [mautrix-telegram docs](https://docs.mau.fi/bridges/go/telegram/authentication.html), undated, M

## 2. Telegram libraries for TypeScript or Bun
**Short answer.** mtcute is the best fit (maintained, MIT, names Bun). `tdl` + TDLib works, with a Bun caveat. GramJS is dead. None was run here.

| Library | Last release | Licence | Unpacked size | Memory | Bun |
|---|---|---|---|---|---|
| [mtcute](https://github.com/mtcute/mtcute) | [0.32.9, 2026-12-05](https://api.github.com/repos/mtcute/mtcute/releases?per_page=3) | MIT | [core 15.4 MB](https://registry.npmjs.org/@mtcute/core/latest) plus small packages | "under 50 MB", own claim, no benchmark | yes, `@mtcute/bun` |
| [tdl](https://github.com/Bannerets/tdl) + TDLib | tdl [8.1.0](https://registry.npmjs.org/tdl/latest), date not found; [commit 2026-12-30](https://api.github.com/repos/Bannerets/tdl/commits?per_page=2) | MIT; [TDLib BSL-1.0](https://github.com/tdlib/td) | 1.4 MB + [macOS arm64 binary 34 MB](https://registry.npmjs.org/@prebuilt-tdlib/darwin-arm64/latest) | runtime figure not found | README: works, "stability may not be the best yet" |
| [teleproto](https://registry.npmjs.org/teleproto/latest) (GramJS fork) | [1.237.1, 2026-12-24](https://api.github.com/repos/sanyok12345/teleproto/releases?per_page=2) | MIT | 5.3 MB | not found | not checked |
| [GramJS](https://api.github.com/repos/gram-js/gramjs) (`telegram`) | [2.26.22](https://registry.npmjs.org/telegram/latest), about 2025-02 (inferred) | MIT | 2.1 MB | not found | not checked |

- Changed in 2026: GramJS was maintained before; its repository is now archived (last push 2026-07-14) and npm marks it deprecated, pointing to teleproto. H

## 3. WhatsApp: official ways for a personal account, and the Terms
**Short answer.** No official API for a personal account. Only WhatsApp's own apps and Web. EU interoperability is for partner companies' apps and EEA users. Coexistence is for Business-app numbers through a Meta partner.

- Interoperability: users in the European Region opt in (iOS, Android) to chat with partner apps; partners must use equal end-to-end encryption. [Meta](https://about.fb.com/news/2025/11/messaging-interoperability-whatsapp-enables-third-party-chats-for-users-in-europe/), 2025-11-14, H
- New 2026-12: group chats (before: one-to-one only), first with Balsio; EEA, 20 people, no web or desktop mentioned. [MacRumors](https://www.macrumors.com/2026/12/04/whatsapp-group-chats-balsio-europe/), 2026-12-04, M. Indonesia is outside it.
- Coexistence: Business app 2.24.17+, onboarding by a Solution Partner or Tech Provider, a webhook for Cloud API, no group sync; app messages stay free. [Meta docs](https://developers.facebook.com/docs/whatsapp/embedded-signup/custom-flows/onboarding-business-app-users/), undated, H
- Indonesia and coexistence: not among the countries in Meta's changelog entries, but a provider says its Indonesian customers use it. [Dualhook](https://dualhook.com/whatsapp-coexistence-countries), counted 2026-12-30, marketing, L. Meta's setup screen is the real test.
- Price: per delivered message since 2025-07-01. Changed 2026-10-01: 1,000 free service messages per number per month, then charged (before: free). [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing), H
- Indonesia rate: vendors give Rp356.65 per service/utility and Rp586.33 per marketing message before 11% VAT ([Kirimin](https://kirimin.id/en/whatsapp-pricing/), marketing, L). [Woztell](https://woztell.com/whatsapp-business-pricing/) gives higher USD rates for the same month; which is right was not settled. Meta's page says no IDR change on 2027-01-01 but shows no rate on the page itself.
- Terms (effective 2021-01-04, still shown): no reverse engineering, "unauthorized or automated" account creation, or substitute software and APIs; accounts may be suspended. [Terms](https://www.whatsapp.com/legal/terms-of-service), H
- Terms (h): do not "make our Services available over a network where they could be used by multiple devices at the same time" except with WhatsApp's own tools. A live view of Web on a second device could be read this way (inference). H
- Guidelines: no "unofficial clients, bulk messaging, auto-messaging, auto-dialing, or automation to harm WhatsApp or our users". [Guidelines](https://www.whatsapp.com/legal/messaging-guidelines), 2026-09-23, H
- Unofficial apps, **or linking your account to them**, break the Terms; temporary or permanent ban or restriction. [Help](https://faq.whatsapp.com/1217634902127718), undated, H. Scraping user data is also a listed cause. [Temporary bans](https://faq.whatsapp.com/1848531392146538), undated, H
- A restricted account cannot start new chats or use linked devices for a set time. [Restricted accounts](https://faq.whatsapp.com/717472490411581), undated, H

## 4. WhatsApp unofficial libraries
**Short answer.** All actively maintained, all against the Terms, with reports of warnings, restrictions and bans, and a real malware problem among look-alike packages.

- [Baileys](https://github.com/WhiskeySockets/Baileys) (MIT): 7.3.1, 2026-12-25 ([releases](https://github.com/WhiskeySockets/Baileys/releases)). whatsmeow (MPL-2.0, Go): [commits 2026-12-22](https://api.github.com/repos/tulir/whatsmeow/commits?per_page=3). whatsapp-web.js (Apache-2.0, drives a browser): [1.34.8, 2026-11-12](https://api.github.com/repos/pedroslopez/whatsapp-web.js/releases?per_page=4). [WAHA](https://github.com/devlikeapro/waha) (Apache-2.0, Docker): [2026.12.1, 2026-12-30](https://api.github.com/repos/devlikeapro/waha/releases?per_page=3); since 2026.6 the paid Plus features are in the free image. H
- "Your account may be at risk" warnings, also for people only replying by hand; some bans at low volume are reported second-hand; no official cause. [whatsmeow #810](https://github.com/tulir/whatsmeow/issues/810), opened 2025-05, closed "not planned" 2026-07, M
- Status uploads in batches from a server: two temporary bans, then permanent. [Baileys #2309](https://github.com/WhiskeySockets/Baileys/issues/2309), 2026-01-30, M (bulk-like use)
- Verified business account restricted on QR scan; a maintainer says this is WhatsApp's response to an unofficial client. [Baileys #2805](https://github.com/WhiskeySockets/Baileys/issues/2805), 2026-09-07, M
- Read-only use: the ban-risk question was asked and closed; no answer was retrievable. [whatsmeow #1396](https://github.com/tulir/whatsmeow/issues/1396), 2026-12-13. Whether read-only is safer: **not found**.
- `lotusbail`, a Baileys fork with 56,000+ downloads, stole messages and linked the attacker's device, which stayed after uninstall. [Security Affairs](https://securityaffairs.com/186174/malware/npm-package-with-56000-downloads-compromises-whatsapp-accounts.html), 2025-12-27, M
- More malicious Baileys forks in 2026, e.g. [@roxylabss/baileys](https://o3.security/malware/npm/@roxylabss/baileys), 2026-12-30, M. Real Baileys also shipped security fixes in December 2026, three of them High in 7.0.2 ([releases](https://github.com/WhiskeySockets/Baileys/releases), H).

## 5. WhatsApp Web used by hand inside a browser the app shows
**Short answer.** It is the official client, and no term read forbids a separate Chrome profile used by hand. Two points are uncertain: Terms (h) above, and how WhatsApp views a browser that software controls (**not found**).

- Linked devices: up to 4. Logged out after 30 days of inactivity ([About linked devices](https://faq.whatsapp.com/378279804439436), H). The phone must log in every 14 days ([How to link](https://faq.whatsapp.com/1317564962315842), H). These look like different triggers; both pages are undated.
- A warning for unofficial web clients, including extensions that show Web inside another interface, was in development: [WABetaInfo](https://wabetainfo.com/whatsapp-is-testing-a-safety-warning-for-unofficial-web-clients/), 2026-09-01, M. A picture stream of an unmodified page is not such an extension (inference).
- New in 2026 (before: every chat reached linked devices): chats with "Restricted chat" on do not show on linked devices. [mautrix #1031](https://github.com/mautrix/whatsapp/issues/1031), 2026-11-05, [Beeper help](https://help.beeper.com/en_US/chat-networks/whatsapp), M
- Background: hidden-page timers are throttled ([Chrome](https://developer.chrome.com/blog/timer-throttling-in-chrome-88), Chrome 88, old, still the reference read). Memory Saver keeps tabs that show notifications or are pinned, and listed sites ([Chrome help](https://support.google.com/chrome/answer/12929150?hl=en), H). Under Energy Saver, CPU-heavy hidden tabs can freeze ([Chrome](https://developer.chrome.com/blog/freezing-on-energy-saver), 2025-01, H). Behaviour of this app's shown Chrome: **not tested**.
- Memory: about 700 MB for one tab in Edge on Windows ([Windows Latest](https://www.windowslatest.com/2026/11/02/i-uninstalled-windows-11s-worst-app-the-2gb-ram-eating-whatsapp-and-the-website-does-the-job-with-less-while-mac-users-still-get-a-native-app/), 2026-11-02, M). A blog figure with no stated method says 260-300 MB (search summary, L). Chrome on an M1: not found.
- Unread count in the title, e.g. "(3) WhatsApp": only a [vendor guide](https://amrita-labs.com/blog/hide-whatsapp-notifications-during-screen-share/) (search summary, L); verify live. Ferdium instead reads the page's IndexedDB `unreadCount` ([recipe](https://raw.githubusercontent.com/ferdium/ferdium-recipes/main/recipes/whatsapp/webview.js), H).
- Reading the count versus sending by script: **no rule found that separates them**. The Terms cover actions "through automated or other means" in unauthorized ways. Reading the tab title or a notification changes and sends nothing, so it is judged lower risk; that is inference, not permission.

## 6. "All messengers in one place" in 2026
**Short answer.** Two designs: official web pages in one window (Ferdium, Rambox, Franz), or protocol clients as linked devices (Beeper, Matrix bridges).

| Product | WhatsApp / Telegram | Own device? | Complaints or limits |
|---|---|---|---|
| Beeper | linked device ([help](https://help.beeper.com/en_US/chat-networks/whatsapp)) / method not checked | On-Device or Cloud; [local Desktop API](https://developers.beeper.com/desktop-api) reads and sends, "personal use", too much sending may suspend accounts | phone needed every 12-14 days; restricted chats missing; history may be incomplete |
| Texts | now Beeper ([page](https://juncts.com/alternatives/texts), 2026-12-24, competitor marketing) | - | no longer a separate choice |
| Ferdium | [web.whatsapp.com](https://raw.githubusercontent.com/ferdium/ferdium-recipes/main/recipes/whatsapp/package.json) / [web.telegram.org](https://raw.githubusercontent.com/ferdium/ferdium-recipes/main/recipes/telegram/package.json) | yes | [2026 issues](https://github.com/ferdium/ferdium-app/issues?q=is%3Aissue+whatsapp+created%3A%3E2025-01-01+sort%3Acreated-desc): calls, loading, sending, audio, notification clicks |
| Rambox | separate web session per app ([support](https://support.rambox.app/v2/getting-started/profiles-session-management.html), search summary, L) | yes | current complaints: not found |
| Franz | web pages (not re-checked) | yes | [last release 2025-04-09](https://api.github.com/repos/meetfranz/franz/releases?per_page=2) |
| mautrix bridges | [whatsmeow linked device](https://docs.mau.fi/bridges/go/whatsapp/authentication.html) / [official client API](https://docs.mau.fi/bridges/go/telegram/authentication.html) | self-hosted, plus a Matrix server | [history gaps](https://github.com/mautrix/whatsapp/issues/1071), [reach-out restrictions](https://github.com/mautrix/whatsapp/pull/1112) (2026); docs: "WhatsApp is known to ban accounts that are too suspicious" |

## 7. Notifications on macOS
**Short answer.** No permitted public way to read other apps' notifications was found. The only route found is an undocumented database that needs Full Disk Access.

- Apple's call returns only your own app's delivered notifications. [Apple reference mirror](https://github.com/Averyy/apple-dev-docs/blob/main/documentation/UserNotifications/unusernotificationcenter/getdeliverednotifications(completionhandler).md), undated, L
- macOS 15+: `~/Library/Group Containers/group.com.apple.usernoted/db2/db`, protected, schema may change any release. [NotiBridge](https://github.com/spdeepak/Notibridge), undated, L. No Apple statement for 2026 was found.
- Reading through Accessibility banners: not found. Either way it sees previews only, not history, and cannot answer (inference). The dashboard's own Chrome receiving the page's notifications and title is the simpler route (inference, not tested).

## Comparison
| Way | Official? | Ban risk and reason | Money | Memory | Reads new | Sends | Phone |
|---|---|---|---|---|---|---|---|
| Telegram Web in shown Chrome | yes | none known: Telegram's own client | free | not found | yes | yes, by hand | via dashboard (not tested) |
| Telegram mtcute / TDLib, own api_id | yes (API) | low: allowed, but account is observed; higher for new numbers | free | under 50 MB claimed / not found | yes | yes | yes, own UI |
| WhatsApp Web in shown Chrome, by hand | yes (client) | low: official client; open points are Terms (h) and controlled browser | free | about 260-700 MB plus Chrome | yes, except restricted chats | yes, by hand | via dashboard (not tested) |
| + read title / notification only | no rule found | low: sends and changes nothing | free | no extra found | count / preview | no | via dashboard |
| + script reads page data (Ferdium style) | no rule found | low to medium: "automated means" wording | free | no extra found | yes | no | via dashboard |
| + script sends | no | medium to high: automation; what is detected is unknown | free | no extra found | yes | yes | via dashboard |
| Baileys / whatsmeow / WAHA / whatsapp-web.js | no | high: Help says linking may ban; low-volume warnings reported | free | not found (web.js also runs a browser) | yes | yes | yes, own UI |
| Beeper (Desktop API) | no (inference from Help) | medium: linked third-party client; no Beeper ban reports found | free to 5 accounts; [Plus $9.99/month](https://apps.apple.com/us/app/-/id6499013100) | not found | yes | yes | Beeper app or dashboard |
| Matrix bridges | WhatsApp no; Telegram yes (API) | WhatsApp high, Telegram low: same as their libraries | free, self-hosted | not found; needs a Matrix server | yes | yes | yes |
| Coexistence + Cloud API | yes | none to low for allowed use; business rules apply | 1,000 service free/month, then about Rp356.65 (L) | webhook only; not measured | yes, new ones; no groups | yes | yes |
| EU third-party chats | yes, EEA partners only | not available to this app | - | - | - | - | mobile |
| macOS notification database | no public API | none at the services (nothing touches them) | free | not found | previews only | no | yes, via dashboard |

## 8. App ids, web pages and phone links
Looked up 31 Dec 2026. H/M/L = confidence. "S" = search summary only. Homebrew casks (`github.com/Homebrew/homebrew-cask/tree/master/Casks`) are the source of the H ids. Mail and Messages were read from the apps on this Mac.

| App | Mac bundle id | Web page | Phone link |
|---|---|---|---|
| WhatsApp | `net.whatsapp.WhatsApp` H | web.whatsapp.com H | `whatsapp://` works in practice, not documented |
| Telegram | `ru.keepcoder.Telegram` H | web.telegram.org H | `tg://` ([docs](https://core.telegram.org/api/links); the bare chat list is not documented) M |
| Telegram Desktop / Lite | `com.tdesktop.Telegram` H / `org.telegram.desktop` L | same | same |
| Slack | `com.tinyspeck.slackmacgap` H | app.slack.com H | `slack://open` ([docs](https://docs.slack.dev/interactivity/deep-linking/)) H |
| Discord | `com.hnc.Discord` H | discord.com/app H | `discord://` L |
| Teams | `com.microsoft.teams2` M | teams.cloud.microsoft (work), teams.live.com (personal) M | `msteams://` L |
| Outlook | `com.microsoft.Outlook` H | outlook.office.com (work), outlook.live.com (personal) M | `ms-outlook://` L |
| LINE | `jp.naver.line.mac` M | none | `https://line.me/R/nv/chat` ([docs](https://developers.line.biz/en/docs/line-login/using-line-url-scheme/)) H |
| Signal | `org.whispersystems.signal-desktop` H | none M | `sgnl://` L |
| WeChat | `com.tencent.xinWeChat` H | web.wechat.com M (some accounts blocked) | `weixin://` L |
| Zalo | `com.vng.zalo` H | chat.zalo.me M | not found |
| KakaoTalk | `com.kakao.KakaoTalkMac` M | none L | `kakaotalk://` L |
| Messenger | `com.facebook.archon` L | facebook.com/messages M (messenger.com ended April 2026) | `fb-messenger://` L |
| Messages | `com.apple.MobileSMS` H | none | not found |
| Mail | `com.apple.mail` H | icloud.com/mail for iCloud accounts M | `message://` L |
| Google Chat | not found (a Chrome web app) | chat.google.com M | not found |

- **App missing on the phone:** Android Chrome does nothing, but an `intent:` link can name a fallback page ([Chrome](https://developer.chrome.com/docs/android/intents)). iPhone Safari shows "address is invalid" (S). The LINE https link opens a download page.
- **A second click can't bring the same window forward for WhatsApp and Slack.** Their pages send `Cross-Origin-Opener-Policy: same-origin`, which cuts our reference to the window and clears its name. Discord sends `same-origin-allow-popups`, Telegram's `/k/` sends none (headers read 31 Dec).
- **Category in the app's own file:** Messages and Telegram Desktop are "social-networking", Mail is "productivity". WhatsApp and the native Telegram: unknown, so both must be in our table.
