# How GUI automation tools decide whether a step worked (T-2203)

All pages accessed 2026-12-29. Tags: **[source read]** code or header text I fetched; **[docs]** official documentation; **[claim]** PR, issue, blog, paper or forum excerpt, not checked in code.
Confidence: [source read] and [docs] medium-high (read through a fetch tool that returns excerpts, so no line numbers); [claim] low-medium. "Inference" marks my own conclusion.

## Short answer
1. cua-driver, Peekaboo and agent-desktop do not let the AX return code alone say "done". They answer at least three ways: confirmed, sent but unconfirmed, failed.
2. agent-desktop's code says it outright: apps report failure after acting and success after doing nothing, "so delivery is settled by observation, not by the code" [source read][AD-MUT].
3. COPY THIS RULE: **the return code only says whether the action may have been sent; only a read-back of what the step was meant to change says it happened; otherwise answer "sent, not confirmed" and never repeat without a fresh look.** (Synthesis, inference.)
4. "Failed, safe to repeat" only when it provably never left: refused before the call, or an illegal argument, dead element or disabled API.
5. Limit: the code is not ignored. Tools still sort codes, and they disagree on -25206 and -25204 (see "Conflicts").
6. Limit: a generic press has no known intended effect; "nothing seen" is not "nothing happened".
7. XCTest/Appium, Playwright, Hammerspoon and the model vendors leave the effect check to the caller.

## Table
Cases: 1 error but it happened. 2 success but nothing happened. 3 target vanishes from its own press. 4 effect cannot be seen. 5 late effect. 6 unrelated change. 7 repeat.

| Tool | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|
| cua-driver | Read-backs, then "unverifiable"; else error [source read][CUA] | "unverifiable" or "suspected_noop" [source read][CUA-OLD] | Window closed: not confirmed, not failed [claim][CUA8432] | "unverifiable" [docs][CUA-C] | 500 ms; menus 1000 ms [source read][CUA] | Only named predicates [source read][CUA-EXP] | "not failure and not success" [docs][CUA-C] |
| Peekaboo | Codes sorted into classes [source read][PB-AID] | "dispatched_unverified" [docs][PB-CLICK] | Lost menu item cannot confirm [claim][PB1317] | "dispatched_unverified" [docs][PB-CLICK] | Typing 250 ms [source read][PB-TYPE] | Same field, exact bytes [source read][PB-TYPE] | retry_safe false [claim][PB1318] |
| agent-desktop | Observe, else delivered_unverified [source read][AD-MUT] | delivered_unverified [docs][AD-JSON] | Sheet gone = verified [claim][AD541] | delivered_unverified [docs][AD-JSON] | 400 ms settle [claim][AD541] | Named postcondition; no proof of cause [docs][AD-JSON] | Only not_delivered is safe [docs][AD-JSON] |
| Appium mac2 / XCTest | Error handling not found | Returns OK after `[element click]` [source read][MAC2] | Not found | No third answer in the handler [source read][MAC2] | Tap can stall on "Wait for app to idle" [claim][XCT] | Not found | Not found |
| Playwright | Not applicable (no AX codes) | Caller asserts [docs][PW-A] | Not found | No third answer found [docs][PW] | Assertions retry 5 s [docs][PW-A] | Caller picks what to assert [docs][PW-A] | Not found |
| Hammerspoon | Own branch for cannotComplete [source read][HS] | "not a guarantee" [source read][HS] | Not found | Not found | Settable AX timeout [source read][HS] | Not found | Not found |
| OpenAI computer use | No error format documented [docs][OAI] | Model reads next screenshot [docs][OAI] | Screenshot [docs][OAI] | Not found | A `wait` action, no guidance [docs][OAI] | Not found | Not found |
| Anthropic computer use | is_error, rest of batch skipped [docs][ANT] | "OK" text; model should screenshot [docs][ANT] | Screenshot [docs][ANT] | Not found | Not found | Not found | Suggested prompt says "try again" [docs][ANT] |

## What the code does after the action

### cua-driver (macOS click, commit 3f6372c)
On a non-success AXPress, `perform_ax_click` tries in order [source read][CUA]:
1. AXOpen case: element replaced and window title changed -> success, not verified.
2. Toggle whose AXValue settles on the pressed state -> verified (only for -25200, -25205, -25206).
3. For AXPress without modifiers: select the nearest row instead -> verified.
4. Window existed before and its WindowServer record is now missing -> "Performed", not verified. A hidden window counts as open.
5. Otherwise error `AXUIElementPerformAction(...) returned <code>`.

- A later change adds "a sheet now blocks the pressed element" -> unverifiable [claim][CUA9452].
- This is still a list of special cases. A SwiftUI alert button that closes its own sheet with -25205 was reported as failing [claim][CUA10318].
- Inference: none of branches 1, 2 or 4 covers a browser tab closing while its window stays open, so our Safari case would likely not be caught by copying this.
- A success answer is "confirmed" only with read-back; a missing advertised action gives "suspected_noop" [source read][CUA-OLD].

### Peekaboo
- `classify(AXError)`: actionUnsupported and attributeUnsupported -> "unsupported"; cannotComplete and failure -> "targetUnavailable"; invalidUIElement -> "staleElement" [source read][PB-AID].
- "Re-observe the same element; never redispatch the mutation or resolve a replacement." [source read][PB-AID]
- Typing is upgraded to "confirmed_change" only if the same field reads byte-for-byte the expected text; secure fields and already-equal values stay unverified [source read][PB-TYPE].
- AXorcist `performAction` just throws on any non-success code; it verifies nothing [source read][AXO].
- Window close: fails if AX says success but the window remains, and does not fall back to Cmd-W [docs][PB-WIN].

### agent-desktop
`signal_or_error` maps the codes [source read][AD-MUT]:
- success -> reported delivered; actionUnsupported, notImplemented -> not delivered (next method may run).
- attributeUnsupported, noValue -> "uninformative": observed change decides, else delivered and unverified, not failed.
- failure and everything else -> error with uncertain delivery.

- After a send, no other method runs: "an acknowledged send whose effect is not seen yet may still land, so no later rung may act on top of it." [source read][AD-CHAIN]
- "a responder can answer kAXErrorSuccess to an action it never published and never ran" [source read][AD-PERF].

## Exact mechanisms worth copying

| Mechanism | Signal, time, words | Source |
|---|---|---|
| Delivery ladder | not_delivered / delivery_uncertain / delivered_unverified / delivered_verified; only the first is safe to retry | [docs][AD-JSON], [source read][AD-SEM] |
| Effect words | confirmed, partial, unverifiable, suspected_noop, refused | [docs][CUA-C] |
| "Unchanged" is not "failed" | suspected_noop means "a bounded readable state remained unchanged, not that the action failed" | [docs][CUA-C] |
| Unchanged after accepted write | stays dispatched_unverified and retry-unsafe: an old readback "does not rule out a delayed write" | [docs][PB-WIN] |
| Stable read | 500 ms deadline, 25 ms poll, then a stability re-check | [claim][CUA9452], [source read][CUA] |
| Menu open | wait up to 1000 ms, return as soon as it shows | [source read][CUA] |
| Window gone | poll until the WindowServer record is missing | [source read][CUA] |
| Caller's post-condition | poll 100 ms, max 10 s, 2 matching samples in a row, else "unknown / stability_unproven" | [source read][CUA-EXP] |
| Typing | 250 ms, poll 20 ms, at most 32 samples, send nothing more | [source read][PB-TYPE] |
| Scroll | verified only if the content origin moved; up to 8 x 40 ms | [claim][AD783] |
| Before acting | visible, stable (same box two frames), enabled, receives events | [docs][PW] |
| Answer to the model | "the press may have worked, so read the window and check the result before you press again." | [claim][OB] |

## Conflicts between sources
- -25206 actionUnsupported: cua treats it as possibly performed [source read][CUA]; agent-desktop as not delivered [source read][AD-MUT].
- -25204: Apple's header says it "does not necessarily mean that the function has failed" and you "can try to call this function again" [source read][AXH]. cua's code comment lists it among requests that never reached the app [source read][CUA], yet its own PR reports a press closing a window with -25204 [claim][CUA8432].
- Target vanished: verified in agent-desktop [claim][AD541], only unverifiable in cua [claim][CUA8432], cannot confirm a Peekaboo menu change [claim][PB1317].
- Apple's short text for -25205 ("The attribute is not supported") gives no hint that a press may have worked [source read][AXERR].

## What nobody solves
- **No observable effect** (copy, sound, background save): the best answer is only "unverified". I found no tool that checks these for a plain press.
- **Effect after the wait window.** All waits are bounded; a late effect is indistinguishable from none.
- **Cause.** "Even `expected_state_observed` does not prove that the action caused the state." [docs][AD-JSON]
- **Safe repeat of an uncertain send.** Tools forbid or discourage it; none read makes a UI press idempotent. cua could still run a second, selecting action after -25204 (open report) [claim][CUA6133].
- **Off-screen state** (lost save reply): a 2026 paper says one screenshot cannot show it; it reads back by identity key at 1, 2, 4, 8, 8 s and never resubmits an unknown submit without proof. Mostly simulation [claim][PAPER].

## What this means for our helper (inference)
- One function for every step: note the target's state before; act; watch up to a bounded time; answer with what was seen.
- Generic signals seen in the tools above: target gone, target value/selection changed, its window gone, a sheet or menu appeared.
- Safari close tab: target gone -> "done: the tab is gone", whatever the code. No -25205 exception needed.
- Nothing seen after success or an uncertain error: "sent, not confirmed". Do not say "failed" and do not resend.
- Never run a fallback (pixel click, row select) after a send that may have landed.

## Not found / not checked
- Line numbers: not available through the fetch tool; links are to files. Peekaboo, AXorcist, agent-desktop and other non-cua links are unpinned `main`/`master`.
- cua current `main` (path returned 404) and the code of the later sheet branch: not read.
- Peekaboo: what a click does after "unsupported" (fallback or not): not checked.
- agent-desktop: the settle helper `settled_within` and its duration constant: not read.
- Apple web docs for AXUIElementPerformAction and `XCUIElement.click()`: not retrievable; header mirror used instead. No Apple statement on what click() guarantees.
- Forum threads about -25200/-25205 after a working press, outside the tool repositories: not found.
- Drag verification and clipboard-effect checks: not found (not searched in depth).
- Playwright source: not read. OSWorld 2, macOSWorld and UI-TARS per-step verification: not checked. Anthropic page: last part not read.

[CUA]: https://github.com/trycua/cua/blob/3f6372c/libs/cua-driver/rust/crates/platform-macos/src/tools/click.rs
[CUA-OLD]: https://github.com/trycua/cua/blob/b4e3caecd709311d613dde29ddac03e29468bb38/libs/cua-driver/rust/crates/platform-macos/src/tools/click.rs
[CUA-EXP]: https://github.com/trycua/cua/blob/b4e3caecd709311d613dde29ddac03e29468bb38/libs/cua-driver/rust/crates/cua-driver-core/src/expectation.rs
[CUA-C]: https://github.com/trycua/cua/blob/3f6372c/libs/cua-driver/docs/action-result-contract.md
[CUA8432]: https://github.com/trycua/cua/pull/8432
[CUA9452]: https://github.com/trycua/cua/pull/9452
[CUA10318]: https://github.com/trycua/cua/issues/10318
[CUA6133]: https://github.com/trycua/cua/issues/6133
[PB-AID]: https://github.com/openclaw/Peekaboo/blob/main/Core/PeekabooAutomationKit/Sources/PeekabooAutomationKit/Services/UI/ActionInputDriver.swift
[PB-TYPE]: https://github.com/openclaw/Peekaboo/blob/main/Core/PeekabooAutomationKit/Sources/PeekabooAutomationKit/Services/UI/ExactLiteralTypingEffectConfirmation.swift
[PB-CLICK]: https://github.com/openclaw/Peekaboo/blob/main/docs/commands/click.md
[PB-WIN]: https://github.com/openclaw/Peekaboo/blob/main/docs/commands/window.md
[PB1317]: https://github.com/openclaw/Peekaboo/pull/1317
[PB1318]: https://github.com/openclaw/Peekaboo/pull/1318
[AXO]: https://github.com/openclaw/AXorcist/blob/main/Sources/AXorcist/Core/Element%2BActions.swift
[AD-MUT]: https://github.com/vercel-labs/agent-desktop/blob/main/crates/macos/src/actions/ax_mutation.rs
[AD-PERF]: https://github.com/vercel-labs/agent-desktop/blob/main/crates/macos/src/actions/ax_perform.rs
[AD-CHAIN]: https://github.com/vercel-labs/agent-desktop/blob/main/crates/core/src/actions/delivery_chain.rs
[AD-SEM]: https://github.com/vercel-labs/agent-desktop/blob/main/crates/core/src/actions/delivery_semantics.rs
[AD-JSON]: https://github.com/vercel-labs/agent-desktop/blob/main/docs/json-output.md
[AD541]: https://github.com/vercel-labs/agent-desktop/pull/541
[AD783]: https://github.com/vercel-labs/agent-desktop/pull/783
[MAC2]: https://github.com/appium/appium-mac2-driver/blob/master/WebDriverAgentMac/WebDriverAgentLib/Commands/FBElementCommands.m
[XCT]: https://developer.apple.com/forums/thread/13427
[PW]: https://playwright.dev/docs/actionability
[PW-A]: https://playwright.dev/docs/test-assertions
[HS]: https://github.com/Hammerspoon/hammerspoon/blob/master/extensions/axuielement/libaxuielement.m
[AXH]: https://github.com/phracker/MacOSX-SDKs/blob/master/MacOSX11.3.sdk/System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/HIServices.framework/Versions/A/Headers/AXUIElement.h
[AXERR]: https://github.com/phracker/MacOSX-SDKs/blob/master/MacOSX11.3.sdk/System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/HIServices.framework/Versions/A/Headers/AXError.h
[OAI]: https://developers.openai.com/api/docs/guides/tools-computer-use
[ANT]: https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
[OB]: https://github.com/openbot-hub/openbot/commit/523bfc30df88fa4ea714fd39ea4d1e735a3be0ab
[PAPER]: https://arxiv.org/html/2611.39728v3
