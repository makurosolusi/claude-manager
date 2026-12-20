# T-628 Provider gateway: Claude Code over Anthropic-type and OpenAI-type connections

Status: Phase 1 approved by the owner on 2026-12-20. OpenAI-type connections are ranked by list order like any other; his will be third.

## 1. Goal and constraints

- **Goal:** each saved connection works whether its provider speaks Anthropic Messages (`/v1/messages`) or OpenAI chat/completions. Failover between connections stays automatic and needs no setup.
- **Constraints:**
  - Bun/TypeScript, shipped as a compiled binary and a Mac app; no Python, no sidecar process.
  - Provider keys never leave the server side.
  - The existing failover, health and probe code keeps working unchanged.
- **Facts that shape the design:**
  - **Formats:** Claude Code speaks only the Anthropic Messages, Bedrock and Vertex formats. It has no OpenAI mode, so OpenAI-type providers need a translator ([gateway protocol](https://code.claude.com/docs/en/llm-gateway-protocol.md)).
  - **Model names:** the tier model names are written into the `env` block of `~/.claude/settings.json` (`src/install/install.service.ts:52`). A settings `env` block outranks the process environment and is overridden only by `--settings` ([settings precedence](https://code.claude.com/docs/en/settings)). So a per-connection model map can't be passed through the child's environment. The gateway maps model names itself.
  - **Failover inputs:** failover reads only HTTP statuses and error codes from Claude Code's events (`src/host/connection.failure.ts:33-45`).
  - **Entry parsing:** the stored-entry parser rebuilds each entry and drops unknown fields (`src/claude/connection.store.ts:38-45`).
  - **Where `claude` is spawned:** the host (chats, terminals, probes), the dashboard server (the Test button) and the CLI (one-shot calls, `connection test`, eval). All of them go through `entryEnv` (`src/host/connections.port.ts:53`, `src/claude/connections.spawn.ts:35`, `src/claude/connection.check.ts:109`).
  - **Hook path:** hooks import `src/claude/connection.env.ts`, so it must stay light (`src/claude/connection.env.names.ts:1-2`).

## 2. Decision

Build a small Anthropic→OpenAI translator into claude-manager, in TypeScript with no new dependency. It runs as a `Bun.serve` bound to 127.0.0.1 only, inside whichever process spawns `claude`.

Only connections with `api: "openai"` go through it. Anthropic-type connections (Default, deepseek) keep today's direct path, byte for byte.

| Option | What it is | Verdict and why |
|---|---|---|
| LiteLLM | Python proxy; `/v1/messages` to any model ([docs](https://docs.litellm.ai/docs/tutorials/claude_responses_api)) | **No.** <br>• Needs a Python runtime in the binary and Mac app, or a pip install by the owner; that breaks zero setup. <br>• A second process to supervise, and a YAML config to keep in sync with `claude-connection.json`. <br>• Its router retries and falls back on its own, which hides the 401/429s our failover acts on. <br>• PyPI 1.82.7/1.82.8 shipped credential-stealing malware in 2026 ([Datadog](https://securitylabs.datadoghq.com/articles/litellm-compromised-pypi-teampcp-supply-chain-campaign/)). |
| Vercel AI SDK (`ai`, `@ai-sdk/openai-compatible`, `@ai-sdk/anthropic`) | Client library: the outbound half only | **No, for now.** <br>• We would still write the inbound Anthropic endpoint and both conversions. That saves only about 200–300 of roughly 1.2k lines. <br>• One path for both API types is no gain. Anthropic-type traffic through `@ai-sdk/anthropic` would lose thinking signatures when streaming ([issue](https://github.com/temporalio/ai-integrations/issues/651)), `cache_control`, beta headers and server tools, so it stays a pass-through anyway. <br>• High version churn: majors 5, 6 and 7 came about every 6–9 months; v7 is reportedly ESM-only with Node ≥22 ([v7 notes](https://atskills.one/vercel/migrate-ai-sdk-v6-to-v7)). Its stream property changed again: `fullStream` is now deprecated in favour of `stream` ([streamText](https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text)). <br>• Errors would map: `APICallError` carries `statusCode`, `responseHeaders` and `responseBody` ([docs](https://ai-sdk.dev/docs/reference/ai-sdk-errors/ai-api-call-error)). But `maxRetries` must be set to 0 (the default is 2), or 429s are hidden. <br>• Bundle size: not verified. <br>• Revisit if we need native non-OpenAI providers (Gemini, Bedrock Converse). That would touch only `gateway.upstream.ts`. |
| Portkey gateway | Gateway product with a `/v1/messages` endpoint | **No.** <br>• Correction to the brief: Portkey's current docs say `/v1/messages` does translate to Chat Completions for "adapter" providers such as OpenAI. Only Anthropic and Bedrock Claude are passed through natively ([docs](https://portkey.ai/docs/aigw/product/ai-gateway/messages-api)). <br>• It "silently drops" unsupported parameters: `thinking`, `cache_control`, `anthropic_beta`, `top_k`. <br>• It's a separate Node server with its own config. Error mapping isn't ours to control. The docs are now Prisma AIRS-branded and enterprise-oriented. <br>• Whether the open-source npm gateway has the same adapter: not verified. |
| `@musistudio/llms` (core of claude-code-router) | Node transformer server ([npm](https://www.npmjs.com/package/@musistudio/llms)) | **No.** A whole server stack and dependency tree from one maintainer, built as a server rather than a library. |
| **Own translator (chosen)** | About 1.2k lines of pure functions plus one `Bun.serve` | **Yes.** <br>• Compiled into the binary; no dependency, no extra process. <br>• We own the error mapping, so failover keeps working unchanged. <br>• Testable with fake servers. <br>• About 1k lines of upkeep, limited to the Messages and chat/completions shapes. |

## 3. Data model

Change `src/claude/connections.types.ts` as follows:

```ts
export type ConnApi = "anthropic" | "openai";
export type TierModels = Partial<Record<"opus" | "sonnet" | "haiku", string>>;
// ConnEntry gains:   api?: ConnApi;  models?: TierModels;     (only meaningful for kind "token")
// ConnEntryView gains: api: ConnApi; models: TierModels | null;
// ConnEntryInput gains: api?: unknown; models?: unknown;
export interface DetectResult { api: ConnApi | null; baseUrl: string; models: string[]; suggested: TierModels; message: string }
```

- **No migration.** A missing `api` reads as `"anthropic"`, which is exactly today's behaviour; it is read-time and idempotent. A missing `models` means "pick defaults".
- **Rollback safety:** old code ignores the new fields.
- **Validation** (`connection.parse.ts`):
  - `parseApi`: `"anthropic"` or `"openai"`.
  - `parseModels`: an object with only opus/sonnet/haiku keys; each value 1–200 characters, no whitespace or control characters.
- **Model resolution at request time:**
  1. `tierOf(model)`: "opus" or "haiku" when the name contains it, otherwise "sonnet". This covers `claude-opus-5-5`, `[1m]` suffixes and unknown names.
  2. `mapModel(requested, map)` returns `map[tier]`.
  3. When the entry has no map, use the suggestion cached in memory per entry and token fingerprint.
- **Default map, `suggestModels(ids)`:**
  1. Drop non-chat ids: anything matching embed, tts, whisper, dall-e, image, audio, realtime, moderation, transcribe or search.
  2. Mark as small any id matching mini, nano, flash, lite, haiku, small or fast.
  3. Rank by the first version number (descending), then by shorter id.
  4. opus = the top non-small model.
  5. sonnet = the next non-small model with a different version, otherwise the same as opus.
  6. haiku = the top small model, otherwise sonnet's.
  - For the owner's proxy this gives gpt-6.2-sol / gpt-5.5 / gpt-5.4-mini.

## 4. Gateway design

- **Process model:** `gateway()` is a lazy singleton in each process that spawns `claude`.
  - It runs `Bun.serve({ hostname: "127.0.0.1", port: 0 })` and then `server.unref()`, so it never keeps a CLI process alive.
  - The host, dashboard and CLI each get their own; nothing is shared through files.
- **Routing:** `routeEnv(env, entry)` calls `entryEnv(env, entry)`.
  - For a routed entry (phase 1: `kind === "token" && api === "openai"`) it then sets `ANTHROPIC_BASE_URL = http://127.0.0.1:<port>/c/<entryId>` and `ANTHROPIC_AUTH_TOKEN = <per-process secret>`.
  - The real key never enters the child env.
  - The gateway reads `readList()` on every request, so a replaced token or edited map takes effect on the next request.
- **Routes:**
  - `POST /c/:id/v1/messages`: the translated call. The `?beta=true` query is ignored.
  - `HEAD /api/hello`: returns 200 (Claude Code's warm-up probe).
  - `POST /c/:id/v1/messages/count_tokens`: returns 404 `not_found_error`. Claude Code then estimates, as allowed by the protocol doc.
  - Anything else: 404.
- **Request, Anthropic to OpenAI** (`gateway.request.ts`):
  - `system` (a string or blocks) becomes one system message; `cache_control` is dropped.
  - User text becomes a text part. A base64 image becomes `image_url` with a data URL; a URL image becomes `image_url`. Document and PDF blocks become the text "[document omitted]".
  - Each `tool_result` becomes a `role: "tool"` message with `tool_call_id`, placed right after the assistant's tool calls and before any user text in the same turn. Text in a result is joined; images in a result become "[image omitted]" in phase 1.
  - Assistant text becomes `content`; `tool_use` becomes `tool_calls` with `arguments: JSON.stringify(input)`. Thinking and redacted-thinking blocks are dropped.
  - `tools` become `{type: "function", function: {name, description, parameters: input_schema}}`. Server tools (any `type` other than custom) are dropped.
  - Tool names that are longer than 64 characters or contain characters outside `[A-Za-z0-9_-]` become `prefix_<8-hex sha256>`. A per-request map turns them back in the response.
  - `tool_choice`: `auto`→`"auto"`, `any`→`"required"`, `tool`→`{type: "function", function: {name}}`, `none`→`"none"`. `disable_parallel_tool_use` becomes `parallel_tool_calls: false`.
  - Other parameters: `max_tokens`→`max_completion_tokens`, `stop_sequences`→`stop`, `temperature` and `top_p` copied. `stream: true` adds `stream_options: {include_usage: true}`. `thinking`, `metadata` and `top_k` are dropped in phase 1.
- **Response, OpenAI to Anthropic** (`gateway.response.ts`):
  - The `message` id becomes `msg_<random>`, and `model` is the requested Claude name.
  - Content: text becomes a text block. Tool calls become `tool_use` blocks; the id is the call id, or `toolu_<random>` when missing; input is the parsed arguments, or `{}` with the raw string as `{"_raw": …}` if the JSON is invalid. Names are mapped back.
  - `finish_reason`: `stop`→`end_turn`, `length`→`max_tokens`, `tool_calls`/`function_call`→`tool_use`, `content_filter`→`refusal`, null→`end_turn`.
  - Usage: `input_tokens = prompt_tokens − cached`, `cache_read_input_tokens = cached`, `output_tokens = completion_tokens`.
- **Streaming** (`gateway.stream.ts`): a `ReadableStream` that parses OpenAI SSE (`data:` lines, `[DONE]`) and emits Anthropic SSE:
  - `message_start`, with empty content and `usage.input_tokens = 0`.
  - Text deltas: `content_block_start{text}` and `content_block_delta{text_delta}`.
  - Tool-call deltas, by `index`: `content_block_start{tool_use, id, name, input: {}}` followed by `input_json_delta` chunks.
  - Each block is closed with `content_block_stop` before the next one opens.
  - At the end, `message_delta{stop_reason, usage}` (with the final usage chunk) and `message_stop`.
  - `event: ping` every 10 s while the upstream is silent.
  - An upstream `data: {"error": …}` chunk, or a broken stream, becomes `event: error` with `{type: "error", error: {type: "api_error" | "overloaded_error", message: <fixed>}}`.
  - A client disconnect aborts the upstream fetch through `req.signal`.
- **Upstream call** (`gateway.upstream.ts`):
  - `fetch(`${baseUrl}/chat/completions`)` with `Authorization: Bearer <token>`.
  - Parameter fallback: on a 400 whose error names `max_completion_tokens`, retry once with `max_tokens`, and remember that choice in memory per entry and model. The same mechanism is reused for `reasoning_effort` in phase 2.
  - No other retries: Claude Code retries itself.
- **Error mapping** (`anthropicError`): the status is kept and the body is `{type: "error", error: {type, message}}`. The message is fixed text such as "OpenAI-type upstream answered 401"; upstream text is never forwarded or logged.

  | Upstream | Status | Anthropic error type | Failover sees |
  |---|---|---|---|
  | 401 | 401 | `authentication_error` | rejected |
  | 403 | 403 | `permission_error` | rejected |
  | 429 with `insufficient_quota`/billing code, or 402 | 402 | `billing_error` | billing |
  | 429 | 429, `retry-after` copied | `rate_limit_error` | rate_limit |
  | 404 | 404 | `not_found_error` | none (`not_found` on Test) |
  | 400 or 422 | 400 | `invalid_request_error` | none |
  | 500, 502 or 504 | same status | `api_error` | Claude Code retries |
  | 503 or 529 | 529 | `overloaded_error` | Claude Code retries |
  | fetch failed or DNS | 502 | `api_error` | Claude Code retries |

## 5. Security

- The server is bound to `127.0.0.1` only, never `0.0.0.0` or `::`.
- Every request except `HEAD /api/hello` must carry `Authorization: Bearer <secret>` or `x-api-key: <secret>`, compared with `crypto.timingSafeEqual`. The secret is 32 random bytes per process, kept in memory only and never written to disk.
- Requests are refused (403) when they carry an `Origin` header, or a `Host` other than `127.0.0.1:<port>` or `localhost:<port>`. This blocks browser CSRF and DNS rebinding.
- Provider keys stay in `claude-connection.json` (0600) and in gateway memory. Children only ever see the local secret.
- Nothing logs request or response bodies, headers or upstream error text; logs hold the entry name, status and latency only.

## 6. Failover, health and probe

- **Unchanged code:** `connection.failure.ts`, `connection.failover.ts`, `connections.state.ts`, `connection.recheck.ts`.
- **How errors reach failover:** the gateway returns the real status and the Anthropic error type. Claude Code's retry and error events therefore carry 401, 403, 429, `billing_error` and so on, exactly as with a native endpoint.
- **Health:** still keyed on the real token's fingerprint (`entryFp`), so a replaced token starts fresh.
- **Live changes:** editing a map needs no restart; the next request uses it. Changing `api` changes `routeEnv`'s output. `connStale` compares the entry id and token fingerprint only, so add `api` to the staleness check (step D below) so that running chats restart onto the new route.
- **Test and probe:** the same `claude -p` ping as today, through `routeEnv` (`connection.check.ts:109`). It proves the whole chain: Claude Code, gateway, provider. It costs one tiny turn, as today.
- **Gateway lifetime:** a child whose gateway process died gets ECONNREFUSED. That counts as the network class: the chat moves, and its restart picks up the new URL. No mark is left on the connection.

## 7. API-type detection (no tokens spent)

`detectApi(baseUrl, token)`, with a 5 s timeout per probe:

1. `POST {base}/v1/messages` with the body `{}`. A JSON answer with `type: "error"` and status 400, 401 or 403 means **anthropic**.
2. Otherwise `GET {base}/models`, then `GET {base}/v1/models`. An answer with `object: "list"` means **openai**. `baseUrl` is normalised to the prefix that answered (for example, `/v1` appended), and the ids go to `suggestModels`.
3. Otherwise `api: null` with the message "Could not tell the API type; choose it." The form keeps Anthropic.

## 8. UI and CLI

- **API:** add `POST /api/claude/connections/detect {baseUrl, token?, id?}` returning `DetectResult` in `src/server/claude.connection.api.ts`.
  - Owner only: agents are refused, like the other writes.
  - With `id` and no `token`, the saved token is used only when `tokenReuseProblem(baseUrl, saved.baseUrl)` returns null.
  - Never echoes a token.
- **Form** (`claude.connections.form.tsx`):
  - An "API" select (Anthropic-compatible / OpenAI-compatible) shown for token connections.
  - Detection runs automatically once the base URL and token are filled (debounced 600 ms) and when Edit is opened. It fills in the API, the normalised URL and the three model dropdowns (opus/sonnet/haiku, options from the detected list); the owner can change any of them.
  - The model dropdowns are shown for OpenAI type only in phase 1.
  - One note for OpenAI type: "Non-Claude model through a built-in translator; Anthropic does not support this. Thinking, web search and prompt caching are reduced."
- **Row** (`claude.connections.row.tsx`): an "OpenAI" badge, and the opus/sonnet/haiku map in the details.
- **CLI** (`connections.command.ts`):
  - `connection list` gets an API column; `--json` includes `api` and `models`.
  - `connection test <name>` works unchanged, through `routeEnv`.
  - There is no CLI add or edit today (`connections.command.ts:14-22`), so parity means list and test.
- **Docs:**
  - `docs/configuration.md` §Connections (line 67): API type, auto-detect, model map, security.
  - `docs/troubleshooting.md`: "404 / not like an Anthropic API" now points to the OpenAI type.

## 9. Risks

- **Fidelity:**
  - No prompt caching; only the provider's automatic caching shows up as `cache_read`.
  - Thinking blocks are dropped, so extended thinking is off.
  - Server tools (web search) are dropped.
  - PDFs and images inside tool results are replaced by text in phase 1.
  - Parallel tool calls are supported.
- **Context windows:** Claude Code assumes Claude's window and compacts late. A provider with a smaller window returns 400; phase 2 maps that to "prompt is too long" so Claude Code compacts.
- **Streaming:** long silent reasoning (covered by pings), malformed chunks, errors mid-stream, and providers that send usage only without `include_usage` (then usage is 0).
- **Budget:** the cost is computed at Claude prices because the response names the Claude model, so it over-counts. That is conservative, but budget caps trip earlier.
- **Policy:** Anthropic does not support routing Claude Code to non-Claude models ([doc](https://code.claude.com/docs/en/llm-gateway)). The form states it.
- **Provider quirks:** some providers reject `max_completion_tokens` (handled by the fallback) or long tool names (handled by the hash).
- **Rollback:** opt-in per entry. Without `api: "openai"`, `routeEnv` equals `entryEnv`. Reverting the merge is safe, and saved files with the extra fields still load.

## 10. Phase 1 coder tasks

Wave 1 runs A, B and C in parallel. Wave 2 runs D and E in parallel, after wave 1 has merged. No file is in two tasks.

### Task A: translator core (wave 1)

- **Depends on:** nothing.
- **Owns (all new):**
  - `src/gateway/gateway.types.ts`
  - `src/gateway/gateway.request.ts`
  - `src/gateway/gateway.response.ts`
  - `src/gateway/gateway.stream.ts`
  - `test/gateway.request.test.ts`
  - `test/gateway.response.test.ts`
  - `test/gateway.stream.test.ts`
  - `test/fixtures/openai-sse/text.sse`, `tools-parallel.sse`, `error-midstream.sse`, `usage.sse`
- **Interfaces:**

  ```ts
  toOpenAI(body: AnthropicRequest, o: { model: string; legacyMaxTokens?: boolean }): { req: OpenAIChatRequest; toolNames: Map<string, string> }
  fromOpenAI(res: OpenAIChatResponse, o: { model: string; toolNames: Map<string, string> }): AnthropicMessage
  anthropicError(status: number, upstream: { code?: string; type?: string } | null): { status: number; body: AnthropicErrorBody; headers: Record<string, string> }
  translateStream(up: ReadableStream<Uint8Array>, o: { model: string; toolNames: Map<string, string>; pingMs?: number }): ReadableStream<Uint8Array>
  ```

- **Tests:**
  - system and tool_result ordering
  - base64 image to a data URL
  - tool-name hashing and its round trip
  - tool_choice mapping
  - every finish_reason
  - usage with cached tokens
  - each row of the error table
  - SSE: text, two parallel tool calls, an error mid-stream, pings with a fake clock, the final `message_stop`
- **Size:** about 500 lines of code plus about 400 of tests.
- **Done when:** `bun test test/gateway.request.test.ts test/gateway.response.test.ts test/gateway.stream.test.ts && bunx tsc --noEmit` passes.

### Task B: models and detection (wave 1)

- **Depends on:** nothing. It uses `TierModels` and `DetectResult` as defined in §3; declare them locally if C hasn't merged yet, then switch the import at merge.
- **Owns (all new):**
  - `src/gateway/gateway.models.ts`
  - `src/gateway/gateway.detect.ts`
  - `test/gateway.models.test.ts`
  - `test/gateway.detect.test.ts`
- **Interfaces:**

  ```ts
  tierOf(model: string): "opus" | "sonnet" | "haiku"
  mapModel(requested: string, map: TierModels | undefined): string
  suggestModels(ids: string[]): TierModels
  listModels(baseUrl: string, token: string, signal?: AbortSignal): Promise<string[]>
  detectApi(baseUrl: string, token: string, o?: { timeoutMs?: number; fetch?: typeof fetch }): Promise<DetectResult>
  ```

- **Tests:**
  - `suggestModels` on the owner's 29-id style list gives gpt-6.2-sol / gpt-5.5 / gpt-5.4-mini.
  - Lists with only small models, or with no versions.
  - `detectApi` against fake `Bun.serve` servers: Anthropic-shaped (a 400 with an error body), OpenAI-shaped (404 on `/v1/messages`, a list on `/models`), a base URL without `/v1` that gets normalised, and an unknown server giving null.
- **Size:** about 180 lines of code plus about 180 of tests.
- **Done when:** `bun test test/gateway.models.test.ts test/gateway.detect.test.ts && bunx tsc --noEmit` passes.

### Task C: data model (wave 1)

- **Depends on:** nothing.
- **Owns:**
  - `src/claude/connections.types.ts`
  - `src/claude/connection.parse.ts`
  - `src/claude/connection.store.ts`: `entryOf`, lines 38-45, keeps `api` and `models`.
  - `src/claude/connections.input.ts`: accepts them; keeps the old values when absent on edit; `api` defaults to "anthropic"; `models` only for token entries.
  - `src/claude/connections.view.ts`: exposes `api` (default "anthropic") and `models` (or null).
  - `test/connections.api.field.test.ts` (new)
- **Tests:**
  - A round trip of PUT, file, read and view keeps `api` and `models`.
  - An old file without the fields reads as anthropic/null.
  - A bad api or models value gives a 400 naming the field.
  - A login entry ignores both.
  - Backup and restore keep them (`connection.backup.ts` stores the whole list; verify it, don't edit it).
- **Size:** about 80 lines of code plus about 120 of tests.
- **Done when:** `bun test test/connections.api.field.test.ts test/claude.connection.test.ts test/claude.connections.api.test.ts && bunx tsc --noEmit` passes.

### Task D: gateway server and spawn wiring (wave 2, after A, B and C)

- **Owns:**
  - `src/gateway/gateway.upstream.ts` (new)
  - `src/gateway/gateway.server.ts` (new)
  - `src/gateway/gateway.env.ts` (new)
  - `src/host/connections.port.ts`: `env: routeEnv`.
  - `src/claude/connections.spawn.ts`: line 35 uses `routeEnv`.
  - `src/claude/connection.check.ts`: line 109 uses `routeEnv`; the `not_found` text at line 63 gains "…or set the API type to OpenAI-compatible".
  - `src/host/manager.connection.ts`: `connStale` also compares a routed entry's `api`. Store it on the stamp as `ConnStamp.api?`; that type change goes in C's file, so C adds `api?: ConnApi` to `ConnStamp` in wave 1.
  - `test/gateway.server.test.ts` (new)
  - `test/gateway.failover.e2e.test.ts` (new)
- **Interfaces:**

  ```ts
  gateway(deps?: { list?: () => ConnList; fetch?: typeof fetch }): { url(entryId: string): string; secret: string; stop(): void }
  resetGateway(): void   // test hook
  routed(e: ConnEntry): boolean
  routeEnv(env: Env, e: ConnEntry): Env
  ```

- **Do not** import `src/gateway/*` from `src/claude/connection.env.ts` (hook path).
- **Tests:**
  - **Server:** 401 without the secret or with a wrong one; 403 with an `Origin` header or a foreign `Host`; `server.hostname === "127.0.0.1"`; `HEAD /api/hello` returns 200.
  - **Translation end to end** against a fake OpenAI upstream (`Bun.serve`): non-stream and stream text, a tool call, an image.
  - **Errors:** each row of the error table, with `retry-after` passed through.
  - **Parameter fallback:** the retry with `max_tokens` happens once and is then remembered.
  - **Abort:** the client disconnecting cancels the upstream request.
  - **Token rotation:** a replaced token is used on the next request.
  - **`routeEnv`:** an anthropic entry is identical to `entryEnv`; an openai entry gets the local URL and secret, and the real token is absent from the env.
  - **Failover e2e:** use `test/fixtures/fake-claude-proxy.ts` with the existing scene fixtures (`test/connection.scene.fixture.ts`). An openai entry whose fake upstream returns 401 must move the chat to the next entry and mark the first one rejected. A 429 with `retry-after` must give exhausted-until. First check whether fake-claude-proxy sends `stream: true` (not verified) and cover that mode.
- **Size:** about 280 lines of code plus about 300 of tests.
- **Done when:** `bun test test/gateway.server.test.ts test/gateway.failover.e2e.test.ts test/manager.connection.failover.test.ts test/connection.wiring.test.ts && claude-manager test --changed && bunx tsc --noEmit` passes.

### Task E: API, UI, CLI and docs (wave 2, after B and C)

- **Owns:**
  - `src/server/claude.connection.api.ts`: the `/detect` route, added to `POSTS`; agents refused.
  - `src/web/components/claude.connections.form.tsx`
  - `src/web/components/claude.connections.row.tsx`
  - `src/commands/connections.command.ts`
  - `docs/configuration.md`
  - `docs/troubleshooting.md`
  - `test/claude.connections.api.test.ts`
  - `test/web.claude.connections.test.tsx`
  - `test/connections.command.test.ts`
- **File sizes:** `claude.connection.api.ts` is 145 lines today. If the detect handler pushes it past about 200, put the handler in the new file `src/server/claude.connections.detect.api.ts`, owned by E.
- **Tests:**
  - **API:** detect with a fake server gives openai with suggestions; detect with an `id` and a changed host is refused; an agent caller gets 403; no token appears in any response.
  - **Form:** detection fills in the API and the dropdowns; the owner can override them; saving sends `api` and `models`; anthropic connections show no dropdowns.
  - **CLI:** the list shows the API column; `--json` has `api` and `models`.
- **Size:** about 220 lines of code plus about 180 of tests.
- **Done when:** `bun test test/claude.connections.api.test.ts test/web.claude.connections.test.tsx test/connections.command.test.ts && bunx tsc --noEmit` passes.

### Phase 1 acceptance (owner smoke test, after the merge)

1. Edit the owner's OpenAI-type proxy connection in Settings › Claude › Connections. Detection should show OpenAI-compatible with gpt-6.2-sol / gpt-5.5 / gpt-5.4-mini. Save it; it stays third.
2. `claude-manager connection test <name>` reports ok.
3. `claude-manager connection use <name>`, then one chat turn with a tool call and one with an image both work.
4. Switch back with `connection use Default`.

## 11. Later phases (not approved yet)

- **Phase 2, about 300 lines:**
  - `gateway.passthrough.ts`: Anthropic-type connections with a model map (Z.ai, Kimi). Rewrite `model`, forward `anthropic-beta` and `anthropic-version`, stream the bytes unchanged. `routed()` gains `|| !!e.models`.
  - Thinking mapped to `reasoning_effort` (low below 4k budget tokens, medium below 16k, else high), using the parameter fallback.
  - Images inside tool results moved into the next user message.
  - Context-length 400s mapped to the "prompt is too long" text.
  - Model dropdowns for Anthropic-type connections too.
- **Phase 3, about 200 lines:**
  - SSE fixtures recorded from the owner's proxy, with secrets scrubbed.
  - A `count_tokens` estimate.
  - `/v1/models` for discovery.
  - Optional per-connection prices for budget accuracy.

Sources: [Claude Code gateway protocol](https://code.claude.com/docs/en/llm-gateway-protocol.md), [LLM gateway policy](https://code.claude.com/docs/en/llm-gateway), [settings precedence](https://code.claude.com/docs/en/settings), [LiteLLM Claude Code](https://docs.litellm.ai/docs/tutorials/claude_responses_api), [LiteLLM PyPI compromise](https://securitylabs.datadoghq.com/articles/litellm-compromised-pypi-teampcp-supply-chain-campaign/), [AI SDK streamText](https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text), [AI SDK APICallError](https://ai-sdk.dev/docs/reference/ai-sdk-errors/ai-api-call-error), [AI SDK OpenAI-compatible](https://ai-sdk.dev/providers/openai-compatible-providers), [AI SDK thinking-signature issue](https://github.com/temporalio/ai-integrations/issues/651), [AI SDK 6](https://vercel.com/blog/ai-sdk-6), [AI SDK v7 notes](https://atskills.one/vercel/migrate-ai-sdk-v6-to-v7), [Portkey Messages API](https://portkey.ai/docs/aigw/product/ai-gateway/messages-api), [@musistudio/llms](https://www.npmjs.com/package/@musistudio/llms)
## 12. Smart behaviours (T-637)

Rule: zero setup. Every behaviour is on by default and needs no field. Owner picks are never overridden.

### 12.1 Auto-return to the top connection
- **Effect:** once Claude (the top entry; the preferred one in manual mode) works again, every chat goes back to it after its current turn. Telegram says "Kembali ke Claude."
- **Today:** `move()` saves the backup as `current` (`connection.failover.ts:235`), and the pick keeps `current` while it is usable (`connections.pick.ts:42-43`). The recheck's `onOk` calls `failover.release(false)` (`connection.wiring.ts:117`), which does nothing when no chat is parked (`connection.park.ts:117`). So chats never return.
- **Change:**
  - `connection.recheck.ts`: `onOk(entry)` passes the entry back.
  - Top watch in `tick()`: when `pick().entry` is not `tryOrder[0]` and the top entry is unmarked, probe the top on `RECHECK_BACKOFF_MS`. This only runs while the current entry is lower in the order.
  - `connection.wiring.ts` `onOk(entry)`:
    1. `release(false)`.
    2. If the entry ranks above `current`, and the last history event is not an owner-pick of `current` (`readHistory(1)`), call `useConnection(port, reg, entry.id, { cause: "429" })`. Add the optional `cause` parameter (default `"owner"`).
  - This reuses the hot swap: `applyConnections` restarts each chat only when it is quiet.
- **Tests:**
  - `test/connection.recheck.test.ts`: an unmarked top is probed on the backoff; `onOk` receives the entry.
  - `test/connection.wiring.test.ts`: after a recheck ok on the top, `current` is the top, stale chats restart, and a "back-to-primary" line is written. An owner-pick of a lower entry is kept.
- **Size:** about 60 lines plus 80 lines of tests.

### 12.2 Self-test on save
- **Effect:** saving a new or re-tokened connection tests it automatically, and the row shows Connected or the error without a Test click.
- **Change:**
  - `connections.port.ts`: add `tested(e): boolean`, meaning `resultNow` is not null for the current token.
  - `ownerChanged()` also checks entries where `!tested(e)`.
  - `src/web/components/claude.connection.tsx`: after a save, if any entry has `connected === null`, reload once after 15 s.
- **Cost:** one ping per new token, the same as a Test click.
- **Test:** `test/connection.recheck.test.ts`.
- **Size:** about 25 lines.

### 12.3 Vision awareness
- **Data:** new file `<hostDir>/connection.caps.json`:
  `{version:1, caps:{"<id>|<fp>|<tier>|<model>":{vision:true|false|null, at}}}`
  A new token or a changed model map gives a new key, so caps reset by themselves.
- **Sources, in order:**
  1. Static: login entries and the api.anthropic.com host are vision-capable, with no call.
  2. Free models-list metadata: Anthropic `/v1/models` `capabilities` ([release notes](https://docs.anthropic.com/en/release-notes/api)), or `input_modalities`.
  3. Otherwise one tiny probe per tier: an 8×8 red PNG with the question "one word: colour?", `max_tokens` 5.
     - It is sent to `routeEnv({}, entry)`'s `ANTHROPIC_BASE_URL/v1/messages`. Routed entries therefore go through the gateway's own translation and fallback; no gateway code changes.
     - "red" or "merah" in the answer means vision. Anything else, or a 400, means no vision. Network errors, 429 and 5xx give `null`, retried later.
- **Unknown counts as capable.**
- **Decision (host):**
  - `RegistryConnection` keeps `needsVision: Set<id>`. It is set in `deliver()` (`manager.delivery.ts:62`, before `ensureLive`) when the turn has images.
  - `connEnv` and `connStale` (`manager.connection.ts:79,114`) pass `avoid` = entries with `vision:false` for that chat's tier. They do so only when some usable entry is not `false`; otherwise there is no avoid, and the notice says images can't be read.
  - Image turn on a no-vision child: `connStale` is true, so `restartLocked` runs before `sendLive`, under the same lock.
  - Failover and parking: `FailoverDeps.extraAvoid(id)` is merged with `blocks.avoid` at `connection.failover.ts:65,216`.
- **Probe trigger:** in the wiring, after a recheck or self-test ok.
- **Tests:**
  - `test/connection.caps.test.ts` (new): store, static rule, metadata parse, probe verdicts with a fake fetch.
  - `test/manager.connection.blocks.test.ts`: a chat with an image avoids the no-vision entry, and falls back when no entry has vision.
- **Size:** about 220 lines plus 200 lines of tests.

### 12.4 Plain notices (Indonesian)
- **Effect:**
  - On Telegram, once per event (events are already one per mark, `connection.failover.ts:218`): "Kuota Claude habis, sementara pakai gpt-6.2-sol lewat koneksi openai; gambar tetap terbaca. Kembali otomatis sekitar jam 14:00."
  - Token rejected: "Token X ditolak; sementara pakai Y. Ganti token di Settings › Claude."
  - Return: "Kembali ke Claude."
  - Chat: the turn line at `connection.failover.ts:240-242` uses the same Indonesian sentence.
- **Change:**
  - New `src/host/connection.plain.ts` with pure `plainSwitch(ev, facts)`.
  - `outage.alert.ts`: `kindOf` adds `"switch"` and `"back-to-primary"`, sent on Telegram with a 30-minute dedupe per destination entry.
  - New optional deps: `facts(entryId) → {model?, vision?}` and `topUntil()`. Without them the sentence leaves out the model, vision and time.
- **Tests:** `test/connection.plain.test.ts` (new), `test/outage.alert.test.ts`, `test/manager.connection.failover.test.ts`.
- **Size:** about 90 lines.

### 12.5 Model watch (daily, free)
- New `src/host/connection.models.watch.ts`: `modelsTick(port, store, send, now)`.
- Runs once a day for token entries with a saved map, using `listModels` (`gateway.models.ts:101`, imported only).
- Sends a notice when a saved model id is gone, and once per new id when `suggestModels(ids).opus` is newer than the saved opus.
- Never edits picks. Store: `<hostDir>/connection.models.json`.
- **Test:** `test/connection.models.watch.test.ts`.
- **Size:** about 90 lines.

### 12.6 Coder tasks (disjoint files)
- **A (wave 1):** `connection.recheck.ts`, `connection.wiring.ts`, `connections.port.ts`, `web/components/claude.connection.tsx`, plus their tests. Covers 12.1 and 12.2.
- **D (wave 1):** `connection.plain.ts` (new), `outage.alert.ts`, `connection.failover.ts` (message lines only), plus their tests. Covers 12.4.
- **E (wave 1):** `connection.models.watch.ts` (new) and its test. Covers 12.5.
- **C (wave 2, after A and D):**
  - Files: `connection.caps.ts` and `connection.caps.probe.ts` (new), `manager.connection.ts`, `manager.delivery.ts`, `connection.failover.ts` (`extraAvoid`), `connection.types.ts`, `connection.wiring.ts`.
  - Also wires D's `facts` and `topUntil`, and E's tick.
- **F (wave 3, waits for #95):** caps and price in `ConnEntryView` / `connections.view.ts`, badge and price in `claude.connections.row.tsx`, and `docs/configuration.md` §Connections.
- **Commands:** `claude-manager test --changed`, then `bunx tsc --noEmit`.

### 12.7 Risks and rollback
- **Returning costs a cache miss:** each return to Claude re-reads each chat's context once. A return happens only after a real ok call.
- **Flapping between top and backup:** the existing per-turn switch cap limits it.
- **Vision probe misread:** a wrong answer gives `null`, which counts as capable, so nothing is wrongly avoided.
- **Gaps:** the needs-vision flag is lost when the host restarts, and images in tool results are not covered.
- **File size:** `connection.failover.ts` is 281 lines and `manager.delivery.ts` is 287, so they need lean edits to stay under 300.
- **Rollback:** each task is a separate merge. The new state files can be deleted safely, and absent files read as empty.

Sources: [DeepSeek Anthropic API](https://api-docs.deepseek.com/guides/anthropic_api), [Anthropic release notes](https://docs.anthropic.com/en/release-notes/api), [List Models](https://platform.claude.com/docs/en/api/models/list)