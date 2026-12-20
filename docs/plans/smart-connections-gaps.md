# Smart connections: closing 5 gaps (T-650 follow-up)


**Recommendation:** fix each gap where its cause is.
- Learn each connection's context limit and pass it to Claude Code with `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, so it compacts before the limit. A quick early refusal in the gateway is only the backstop.
- Buffer tool calls, so parallel tool calls can't be cut.
- Give the host the gateway's own failure facts, and let the existing transient retry decide (it already refuses to resend after a side-effect tool).
- Choose tools by use in the conversation.
- Read the answering model from the stream.
- Mark outage workers as shown, expire them, and drop them when relaunched.
- **Rejected:** routing big contexts to another connection. It costs a full cache miss, failover already moves chats, and it would need per-turn routing in the host.

### Gap 1: learned context limit (Task B, wave 2)
- **New `src/gateway/gateway.limits.ts`.** Stored in `<hostDir>/connection.limits.json` through `writeSecretFile`. A missing or corrupt file reads as empty, like `connection.caps.ts:30`.
  ```ts
  interface LimitRecord { okTokens: number|null; failTokens: number|null; ratio: number|null; at: number }
  interface LimitsState { version: 1; limits: Record<string /* `${id}|${fp}|${model}` */, LimitRecord> }
  learnOk(s, key, est, promptTokens, now): boolean   // ratio = EMA(promptTokens/est); clears failTokens when promptTokens >= failTokens
  learnFail(s, key, est, now): boolean               // failTokens = min(failTokens, est*(ratio??1))
  compactWindow(s, entryId, fp, now): number|null    // max(100_000, floor(minFail*0.85)); only fail records < 7 d old
  tooBig(r, est, now): boolean                       // failTokens && est*(ratio??1) >= failTokens && now-at < 24 h
  ```
  - `est` is `countTokens(body).input_tokens` (`gateway.local.ts:29`), reused as is.
- **`gateway.response.ts`:** export `contextExceeded` and a `promptTooLong()` Response helper that reuses `PROMPT_TOO_LONG`.
- **`gateway.upstream.ts` `forward`:**
  1. Before the post: if `tooBig`, return `promptTooLong()` without calling the provider.
  2. On a context failure: `learnFail`.
  3. On success: `learnOk`. Non-stream takes usage from the JSON; stream takes it from A's `onDone`.
  4. Also call C's `noteFailure` on non-ok and network answers.
  5. Log `toOpenAI(...).dropped` once per entry and dropped-set hash, as an in-memory set on `UpstreamMemory`.
- **`gateway.env.ts` `routeEnv`:** for a routed entry, set `CLAUDE_CODE_AUTO_COMPACT_WINDOW = compactWindow(...)` when one is learned and the env doesn't already set it. The owner's own value always wins.
  - Docs: [model-config, "Context window behind an LLM gateway" and "Set the auto-compact window"](https://code.claude.com/docs/en/model-config.md), [env-vars](https://code.claude.com/docs/en/env-vars).
- **Why it is sound:** Claude Code compacts at about 92% of the window (400K → 367K per the docs). With the owner's fail point near 180K, the window is 153K and compaction starts near 140K, before the provider fails. Requests too big to send early-fail with the "prompt is too long" wording that T-650 already relies on. The upstream would reject the same request anyway, so nothing gets worse.
- **Docs:** `docs/configuration.md` §Connections (learned limit, tool cap note, the model that answered) and `docs/troubleshooting.md` (413/429 "limit: key/tokens").
- **Tests:**
  - new `test/gateway.limits.test.ts`
  - `test/gateway.server.test.ts`: a fake upstream answering 413 above N chars; the next big request gets a 400 "prompt is too long" without an upstream hit; a success raises the limit.
  - new `test/gateway.env.test.ts`: env set, the owner's env kept, an anthropic entry untouched.

### Gap 2: interleaved tools and unknown errors (A: stream; C: host)
- **A, `gateway.stream.ts`:**
  - Text still streams live. Tool calls are buffered per OpenAI `index` in a `Map` and are no longer opened as they arrive.
  - In `finishMessage`, close the text block, then emit each tool in ascending index: start, one `input_json_delta` with `JSON.stringify(toolInputOf(args))` (reused from `gateway.response.ts:67`), stop. A tool with no name is skipped.
  - `fail()` discards the buffer.
  - New option `onDone?: (r: {ok:true; usage: OpenAIUsage|null} | {ok:false; kind:"stream"|"overloaded"}) => void`, called once.
  - **Rejected:** streaming each tool when the next index appears. Providers really do interleave. Buffering only delays tool start until `message_stop`, which Claude Code waits for anyway.
- **C, new `src/gateway/gateway.failures.ts`:** in-memory evidence of recent failures, per process.
  ```ts
  interface GatewayFailure { entryId: string; at: number; kind: "stream"|"status"|"network"|"gone"; status: number|null; type: string }
  noteFailure(f); recentFailure(entryId, sinceMs, now?): GatewayFailure|null; resetFailures()
  ```
- **C, `turn.error.classify.ts`:**
  - `TurnFailureInput.gateway?: {kind, status, type, at: string}`.
  - In `causeOf`, only when the API status is null and before the hook, tool, exit and unknown checks:
    - kind `stream` → class "stream"
    - kind `network` or `gone` → class "network"
    - 5xx → class "server"
    - 529 → class "overloaded"
  - The cause names the gateway and its time, e.g. "The OpenAI-type provider's answer broke off mid-stream (local gateway, 07:13)".
  - These classes are in TRANSIENT, so the existing rule (`:121-123`) resends once only when no side-effect tool ran, and it isn't already a resend.
  - A real "unknown" stays without a retry.
- **C, `connection.turns.ts:102`:** for a routed entry, add `gateway` from `recentFailure(entry.id, now-10min)`. Add kind `gone` when `rec.conn.gw` is not the current `port.env({}, entry).ANTHROPIC_BASE_URL`.
- **C, the gateway-restart cause:**
  - `connections.types.ts:103`: `ConnStamp.gw?: string`.
  - `manager.connection.ts:114`: stamp `gw` = the env's `ANTHROPIC_BASE_URL` when routed.
  - `connStale`: also stale when `stampRouted(c) && c.gw && c.gw !== port.env({}, next).ANTHROPIC_BASE_URL`.
  - `host.wiring.ts:267`: after `reattachAll`, run `void reg.applyConnections()`, so handed-off routed chats restart when quiet.
- **Tests:**
  - A: `test/gateway.stream.test.ts` with two interleaved tool calls (0, 1, 0, 1 chunks) giving complete inputs, invalid args giving `_raw`, and `onDone` ok/fail.
  - C: `test/turn.error.classify.test.ts` (gateway evidence becomes stream class with one retry; side-effect tools mean no retry; no evidence stays unknown); `test/connection.turns.test.ts`; new `test/manager.connection.gateway.test.ts` (an old `gw` stamp is stale; boot applies it).

### Gap 3: tool choice and note (Task A, `gateway.request.ts`)
- **Priority:** the forced tool, then tools already called in this conversation (`tool_use` names in `body.messages`, newest first), then built-ins, then MCP tools in their given order.
- **Output order:** the kept tools are emitted in their original order. The same input always gives the same bytes, and the set changes only when a newly used tool enters, so cache misses stay rare.
- **Note:** append one line to the end of the system message: "[claude-manager] This connection accepts at most 128 tools; N were left out: a, b, … (first 20). If a task needs one, say so."
- **Return type:** `toOpenAI` returns `{req, toolNames, dropped: string[]}` (an added field).
- **Tests:** `test/gateway.request.test.ts`: 140 tools with an MCP tool used in history keeps it, the note lists what was dropped, output is identical for identical input.

### Gap 4: show the real model (Task E)
- `chat.events.ts:208`: the message event gets `model?` from `j.message.model`, skipping `"<synthetic>"` (the same rule as `transcript.read.ts:119`).
- `web/lib/managers.model.ts`: `ChatMessage.model?`, and `ChatState.servedModel: string|null`, set in `applyMessage` and `emptyChat`.
- `workspace.active.tsx:161`: `model: chat.servedModel ?? meta.model ?? m.model`.
- `workspace.chat.tsx:196`: the footer shows the model of the reply's last message, else `crew.model`.
- `workspace.dock.cards.tsx`: the Model row gets a tooltip from `rerouteNote(requested, served)` (`web/lib/reroute.ts:7`) when the two differ.
- **Tests:** `test/chat.events.test.ts`, `test/web.workspace.chat.test.tsx`.

### Gap 5: outage notice (Task D)
- `workers.rec.ts`: `Rec.noted?: boolean`; `carriedRec` reads it. Add pure `supersedes(newRec, carried)`: same type, and the same description (trimmed, case-insensitive) or the same prompt.
- `workers.types.ts`: `CarriedWorker.noted?: boolean`.
- `workers.carry.ts`: `saveCarried` keeps `noted`.
- `workers.registry.ts`:
  - `add()`: a top-level call marks the carried workers it supersedes `resumed = true`.
  - `exportCarried`: drops host-stopped workers whose `endedAt` is more than 7 days old, and carries `noted`.
  - New `outageNote(now): string`: builds the note from un-noted, host-stopped, unresumed workers that ended less than 24 h ago, then marks them noted.
  - Keep the additions to about 15 lines: the file is already 319 lines.
- `workers.outage.ts`: `outageWorkersNote` filters `!noted` and age; remove `outageNoteFor`.
- `host.brain.ts:238-240`: remove the outage part.
- `manager.lifecycle.ts:240`: on the first send, prepend `live.workers.outageNote(now)`.
- **Tests:** `test/workers.outage.test.ts` (shown once, expired, superseded), `test/host.brain.outage.test.ts` (move or adjust), `test/workers.carry.test.ts`.

### File ownership
- **A:** `src/gateway/gateway.stream.ts`, `gateway.request.ts`, `test/gateway.stream.test.ts`, `test/gateway.request.test.ts`
- **C:** `src/gateway/gateway.failures.ts` (new), `src/host/turn.error.classify.ts`, `connection.turns.ts`, `manager.connection.ts`, `host.wiring.ts`, `src/claude/connections.types.ts`, plus tests
- **D:** `src/host/workers.{outage,registry,rec,types,carry}.ts`, `host.brain.ts`, `manager.lifecycle.ts`, plus tests
- **E:** `src/host/chat.events.ts`, `src/web/lib/managers.model.ts`, `src/web/components/workspace.{active,chat,dock.cards}.tsx`, plus tests
- **B (wave 2):** `src/gateway/gateway.limits.ts` (new), `gateway.upstream.ts`, `gateway.response.ts`, `gateway.env.ts`, `docs/configuration.md`, `docs/troubleshooting.md`, plus tests

Each task: `claude-manager test --changed && bunx tsc --noEmit`.

### Risks and rollback
- An early refusal on a stale limit: the refusal window lasts only 24 h, and a success clears it.
- A wrong ratio estimate: the 0.85 margin and the 100K floor absorb it.
- Buffered tools start later: by seconds at most.
- Concurrent writes to the limits file from host, dashboard and CLI: the last writer wins, and the limit is learned again.
- Supersede by matching description can mis-match: the effect is only a hidden notice.
