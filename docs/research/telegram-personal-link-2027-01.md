# Linking one person's own Telegram chats to a local dashboard (research, T-2609)

Accessed 2027-01-01. "Date" is the source's own date ("n/d" = not seen). Confidence: H = primary source read, M = secondary source or search summary, L = weak or inferred.
Most `core.telegram.org` fetches failed; `blogfork.telegram.org` (a telegram.org copy, may lag) and search summaries of core pages were used instead.

## Verdict
- Least manual work: **Chat Automation** (connect his existing bot to his profile). No my.telegram.org, no account login, no Premium. It does **not** meet the goal alone: no groups, no old history.
- Full goal (private chats and groups): the planned **MTProto login** remains the way. No newer 2026 method giving third-party message access was found.

## 1. my.telegram.org/apps form and result page
| Fact | Source | Date | Conf. |
|---|---|---|---|
| Fields: App title, Short name, URL (may be blank), Platform, Description; button "Create application"; menu "API development tools" | [gramgpt](https://gramgpt.io/en/blog/telegram-api-id) | 2026-12-21 | M |
| Short name: 5-32 characters, Latin letters and digits | [gramgpt](https://gramgpt.io/en/blog/telegram-api-id) | 2026-12-21 | M |
| Conflict: another source says lowercase letters and digits only. Lowercase satisfies both | [konadu](https://konadu.dev/telegram-api-app-short-name-error) | 2026-03-22 | M |
| Length/character limits of App title, URL, Description: **not found**. Full Platform list: **not found** (Desktop and Android are mentioned) | [tdlib #273](https://github.com/tdlib/telegram-bot-api/issues/273) | 2022-2025 | M |
| Result page "App configuration" shows "App api_id" and "App api_hash" at the top, server addresses below. Trailing colon not verified | [gramgpt](https://gramgpt.io/en/blog/telegram-api-id), [shiba-bank](https://shiba-bank.com/en/guides/telegram-api-id) | 2026-12-21, 2026-10-02 | M |
| The hash may be shown masked as dots, so copied page text may lack it | [gettgapi](https://gettgapi.com/en/guides/my-telegram-org-error) | 2026-12-26 | L |
| api_hash is 32 hex characters (inferred from the shape of nchat's built-in value) | [nchat source](https://raw.githubusercontent.com/d99kris/nchat/master/lib/tgchat/src/tgchat.cpp) | n/d | M |

Parser advice (not tried on the real page): make colon and line breaks optional, e.g. `App\s+api_id\s*:?\s*(\d+)` and `App\s+api_hash\s*:?\s*([0-9a-f]{32})`; if only the id is found, ask for the hash alone.

## 2. Bare "ERROR" on app creation
An official cause from Telegram: not found. Fixes that commenters in [tdlib #273](https://github.com/tdlib/telegram-bot-api/issues/273) said worked:
| Fix | Date | Conf. |
|---|---|---|
| Turn off a Chrome extension; use another browser | 2022-10, 2023-01 | M |
| Change title / short name; change the Platform value | 2023-04, 2023-05 | M |
| Turn VPN off and choose platform Android | 2023-05 | M |
| Use an IP that never registered an app (IP blacklist suspected) | 2024-11 | M |
| Use a web proxy (second user confirmed); contradicts "no proxy" advice | 2024-12 | L |
| Ignore the box and keep clicking "Create application" | 2024-12, 2025-01 | M |

- Same thread: another user said VPN, browser, DNS and ad-block changes did not help (2023-01). M
- Also named, not user-confirmed: short name under 5 or with symbols, flagged account, server fault, rate limit. [konadu](https://konadu.dev/telegram-api-app-short-name-error), 2026-03-22. M
- The app may exist despite the error: reload the apps page before retrying. [gettgapi](https://gettgapi.com/en/guides/my-telegram-org-error), 2026-12-26. L
- One api_id per account: [maintainer comment, tdesktop #4717](https://github.com/telegramdesktop/tdesktop/issues/4717), 2018. M (old)

## 3. Business bots / Chat Automation
| Question | Answer | Source | Date | Conf. |
|---|---|---|---|---|
| Normal user? | Yes: "every Telegram user can connect a bot to their profile"; Settings > Chat Automation; he chooses chats | [blog](https://telegram.org/blog/ai-bot-revolution-11-new-features) | 2026-05-07 | H |
| Premium? | Not needed (Bot API 10.0). Premium in Indonesia, for reference: Rp59.000/month | [changelog](https://blogfork.telegram.org/bots/api-changelog), [price](https://giftclub.app/blog/telegram-premium-price) | 2026-05-08, 2026-11 | H, M |
| Groups? | No: private chats only | [entergram](https://www.entergram.com/blog/telegram-chat-automation-bots-on-your-profile), [rights](https://blogfork.telegram.org/constructor/businessBotRights) | 2026-10-14, n/d | M |
| Older messages? | Not delivered; no getHistory/getDialogs in the allowed method list | [connected bots](https://blogfork.telegram.org/api/bots/connected-business-bots), [entergram](https://www.entergram.com/blog/telegram-chat-automation-bots-on-your-profile) | n/d, 2026-10-14 | M |
| Mark as read? | Yes, with `read_messages` (Bot API `can_read_messages`) | [rights](https://blogfork.telegram.org/constructor/businessBotRights) | n/d | H |
| Reply limit | Only chats with an incoming message in the last 24 hours | [rights](https://blogfork.telegram.org/constructor/businessBotRights) | n/d | H |

- Rights: reply, read_messages, delete_sent_messages, delete_received_messages, edit_name, edit_bio, edit_profile_photo, edit_username, view_gifts, sell_gifts, change_gift_settings, transfer_and_upgrade_gifts, transfer_stars, manage_stories. Only the first two are needed here. [rights](https://blogfork.telegram.org/constructor/businessBotRights), H
- Chat filters: existing_chats, new_chats, contacts, non_contacts, chosen/excluded users. [connected bots](https://blogfork.telegram.org/api/bots/connected-business-bots), H
- One connected bot per account; the bot must have business mode enabled or connecting fails (`BOT_BUSINESS_MISSING`). [core](https://core.telegram.org/api/bots/connected-business-bots), n/d, M

## 4. One phone only
- Does tapping `tg://login?token=` on the same phone log in? **Not found.** An open-source project was still experimenting with it: [mctl-telegram PR 941](https://github.com/mctlhq/mctl-telegram/pull/941), n/d, L
- Documented flow: the token is shown as a QR code (about 30 s life) and accepted by a logged-in app. [core qr-login](https://core.telegram.org/api/qr-login), n/d, M
- Without a second screen: third-party apps may log in with a code delivered inside Telegram (phone number + code). [core auth](https://core.telegram.org/api/auth), n/d, M
- Passkeys (launched 2025-12): unofficial apps cannot use them. [core passkeys](https://core.telegram.org/api/passkeys), n/d, H
- "Log in with Telegram" (OpenID, 2026-03) is an identity login; a message-reading scope was not found. [blog](https://telegram.org/blog/member-tags-disable-sharing-and-more) (summary only), [library README](https://root.packagist.org/packages/oleksyuk/oauth2-telegram), 2026, M

## 5. api_id in public repositories
| Client | What it does | Source | Conf. |
|---|---|---|---|
| nchat | **Ships** its own pair, hex-encoded; `TG_APIID`/`TG_APIHASH` override | [source](https://raw.githubusercontent.com/d99kris/nchat/master/lib/tgchat/src/tgchat.cpp) | H |
| Telegram Desktop | Builders supply their own; publishes a restricted TEST ONLY pair, not for release | [docs](https://raw.githubusercontent.com/telegramdesktop/tdesktop/dev/docs/api_credentials.md) | H |
| Telegram-TT | Empty `TELEGRAM_API_ID`/`HASH` in the example env | [.env.example](https://raw.githubusercontent.com/Ajaxy/telegram-tt/master/.env.example) | H |
| Nekogram | README: builder fills values in `Extra.java`; whether values are committed: not checked | [repo](https://github.com/Nekogram/Nekogram) | M |
| Unigram | README read: **not found**. tg CLI: not checked | [Unigram](https://github.com/UnigramDev/Unigram) | L |

- A published sample/default id gets `API_ID_PUBLISHED_FLOOD`: [tdesktop #4717](https://github.com/telegramdesktop/tdesktop/issues/4717), 2018, H (old); a fork still replacing one: [NabdhGram PR 51](https://github.com/alrasby/NabdhGram/pull/51), 2026-11, M
- A block of nchat's (or another client's own) shipped id: **not found**.
