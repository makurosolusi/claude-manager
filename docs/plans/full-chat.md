# A chat that never fills up (T-1149): design

2026-12-23. The user's part: nothing. The revision comes first and wins where the two differ.

## Revision

STATUS: DONE: design revised to the rule; his part is now "nothing". This replaces the matching points in `/Users/bip/.claude-manager/verify/731dc1fb-0922-4035-b3c2-9260ed6af2e1/r-a84d20ad.report.md`; the rest of that plan stands. Read-only, no tests run.

**Options and his part**
1. Strip plus "Go on in a new chat" (today): read a warning, decide, press, wait. Rejected.
2. Claude Code's own condensing only: nothing to press, but he must notice and repeat what was lost. Rejected.
3. **Chosen:** the app carries open work over, checks and repairs it, and condenses while he is away. **His part: nothing.**

**Changes to the plan**
- **No question for him.** 400k is our default. It can be undone, and he never needs to know the number.
- **No paid run needed.** Proof is the fake Claude test, a free look back over his 38 recorded condensings, and the app's own check on every real one after install.
- **The line is not a notice.** "Memory tidied · 12 open things carried over" replaces today's "Context compacted" divider. It asks nothing, and opening it is optional.
- **"Go on in a new chat" is never suggested.** It stays in the ⋮ menu only so that nothing he knows disappears. Clicked during work, it moves by itself when the work ends (no greyed button).
- **A second chore, found in the code:** when a chat really is too long, he is told "Run /compact or start a new chat, then send it again" (`src/host/turn.error.classify.ts:148`). Instead, the host will:
  1. condense and resend his message once;
  2. if that fails, move the chat itself with the existing hand-over (`src/host/chat.next.ts:84`), which puts everything back on failure;
  3. if that fails too, keep his message and retry at the next quiet moment.
  Changed since (T-1492): step 2 is gone. The app never starts a chat by itself; after the last try it offers "Go on in a new chat" as one button.
- **Failed idle condensing or missing items:** retried or repaired silently, logged for us, never shown to him.

**Task changes**
- D also owns `src/host/turn.error.classify.ts` and its tests, and rewrites the same advice in `docs/troubleshooting.md:68`. New test: a too-long error leads to one condense and one resend, never a double send.
- C drops the greyed state and its words.
- **Collision:** the foundation work (T-1152) also changes the session-start text, so A should start after it merges. Its up to 900 protected characters share the 10,000 limit. A needs a test that the carry-over and the foundation text both survive with a full brain.

**Build first:** A, then C together with D's too-long repair, so the warning goes away together with its cause.

**Not verified:** that a rejected message can be resent safely in every case (the resend test must prove it), and the three open points from my last report.

## Full design

STATUS: DONE: design ready. Build the carry-over (A) and remove the strip (C) first. No code run, no paid run.

**Found**
- His chat has now condensed 38 times: 30 at ~367k tokens, only the last 8 at ~967k. These match Claude Code's 400k and 1M windows. Why it moved to 1M: unknown (no setting in `~/.claude/settings.json` or `~/.claude.json`).
- **Proven loss:** only 23 of 38 hand-backs held a "Latest owner order", and 7 of those were not his words (watchdog lines, "Connection dua was rejected"). `lastOrder` (`src/policy/state.checkpoint.ts:105`) accepts `[claude-manager]` texts and reads only the last 1 MB.
- The capsule comes near the end of a 10,000-character hook output that is cut from the end (`src/commands/hook.lifecycle.ts:159-170`), so a long brain can cut it.
- **Filler:** Claude's own task list was re-sent 335 times, 141 of them over 100,000 characters (up to 348 items). It stops before the last 4 condensings, so what fills those is unknown. 19 worker lists exceeded 40,000 characters.
- **Works already:** checkpoint, brain, index of everything said, "compacted" divider with summary. **Missing:** a tool to search this chat's past, a check after condensing, idle condensing.

**Research**
- [Hooks](https://code.claude.com/docs/en/hooks): PreCompact stdout is used "as instructions for the compaction summary". PostCompact gets `compact_summary` but has "no decision control". SessionStart can add text, "capped at 10,000 characters".
- [Window](https://code.claude.com/docs/en/model-config#compaction-near-400k-on-a-1m-model): `auto` is 400K, tuned "for the best cost and performance".
- [Idle compaction](https://code.claude.com/docs/en/settings-reference#idlecompaction) covers terminal, VS Code and desktop; our hosted chats are not listed.
- [Survival](https://code.claude.com/docs/en/context-window#what-survives-compaction): background subagents "Keep running".
- [Large results](https://code.claude.com/docs/en/mcp#mcp-output-limits-and-warnings): MCP text over 50,000 characters goes to a file.
- [Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing) and the memory tool are API features; I found no Claude Code switch.
- [Quality](https://platform.claude.com/docs/en/build-with-claude/context-windows): "As token count grows, accuracy and recall degrade". No official threshold. A [small pilot](https://arxiv.org/html/2605.02173v1) had Opus 4.7 at 5/5 at 512K, 3/5 at 1M.

**Design**
1. **Screen:** no strip. The divider becomes the quiet line and opens what was kept. "Go on in a new chat" sits permanently in the chat's ⋮ menu beside Rename and Archive, and in the opened panel. While work runs it is greyed with the reason.
2. **Carry-over:** app data only, placed first after a condensing. 6,500 characters inline; the full text goes to `_carry.md` in the brain folder, with its path given.
   - Order: all open requests (T-n, state, title), open questions, helpers and folders, his last 8 messages word for word, decisions with reasons, files, check/install commands.
   - `Carry { v:1, session, at, requests:[{id,title,status}], questions:[{id,text}], helpers, orders:[{at,text}], decisions:[{id,reason}], files, commands }`
   - `open.json` gains optional `questions` and `orders` (from `task_inbox`); no migration.
   - Check: the host compares the carried ids with tasks.db and sends any missing ones with the next turn.
3. **Past:** `chat_recall {query, limit≤10}` returns time, speaker, words, link. The carry-over ends: "Look here before you say you don't know or ask him again."
4. **Moment:** window 400k. The host also sends `/compact` after 20 quiet minutes above 250k tokens, before the one-hour cache ends. Never with helpers, approvals or shells running; then the 400k limit acts. Estimate at Opus 5.6 prices: ~$0.30 warm, ~$1.60 cold.
5. **Filler:** `list_workers` returns running plus the last 10 ended, without `result`. The carry-over tells the manager to delete finished items from its own list (effect unverified).
6. **Small windows:** Claude Code caps 400k at the model's window. A smaller learned limit wins. Below 100k, also set `CLAUDE_CODE_MAX_CONTEXT_TOKENS`.

**Parallel tasks** (D starts after A)
- **A, carry-over:** new `src/policy/carry.ts`; `state.checkpoint.ts` (reuse the `ownWords` filter, exported from `search.said.ts`), `resume.capsule.ts`, `hook.compact.ts`, `hook.lifecycle.ts`, `src/tasks/tasks.open.ts`. Tests: new `test/carry.test.ts`, `test/hook.lifecycle.test.ts`, `test/supervise.checkpoint.test.ts`.
- **B, lookup and caps:** new `src/mcp/mcp.said.ts`; `mcp.tools.ts`; `search.index.ts` (session filter, and an open that never resets the index). Tests: `test/chat.search.test.ts`, `test/mcp.server.test.ts`.
- **C, screen:** `workspace.active.foot.tsx:65`, `workspace.next.chat.tsx`, `workspace.chat.menu.tsx`, `workspace.header.more.tsx`, `workspace.recents.tsx`, `chat.system.cards.tsx`, `src/web/lib/chat.system.ts`. Tests: `test/chat.next.test.tsx`, `test/web.chat.system.test.tsx`.
- **D, host:** new `src/host/host.condense.ts` (idle and check) and `src/server/carry.api.ts` (panel data); `api.routes.ts`, `host.timers.ts`, `manager.connection.ts`, `gateway.env.ts`, `gateway.limits.ts`, `docs/configuration.md`, `docs/troubleshooting.md`. Tests: new `test/host.condense.test.ts`, `test/gateway.env.test.ts`.
- **E, proof:** `test/fixtures/fake-claude.ts` (add `/compact`), new `test/context.survival.test.ts`, new `scripts/context.census.ts` (what fills each window).

Run `bun test <those files>` and `bunx tsc --noEmit`.

**Proof:** seed 30 facts and 10 orders; the fake's summary drops everything. Pass: 10/10 orders carried, 30/30 facts found by `chat_recall`. Run it on old and new code. A real before/after pair at a 100k window: roughly $2-4, needs his yes.

**Words (EN / ID)**
- Memory tidied · 12 open things carried over / Ingatan dirapikan · 12 hal terbuka ikut terbawa
- What was kept / Yang disimpan
- Tidying memory… / Merapikan ingatan…
- Go on in a new chat / Lanjut di chat baru
- Available when the work is done / Bisa dipakai setelah pekerjaan selesai

**Risks**
- `/compact` must not be filed as his order.
- Idle condensing must run before the idle reaper (its timing not checked).
- That `task_inbox` holds every message of his is likely, not verified.
- Rollback: revert per group; his own window variable always wins.

**Question for him:** 400k instead of 1M? I recommend yes: it condenses more often, but works further from the range where quality drops.
