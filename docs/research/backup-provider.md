STATUS: PARTIAL: research is done, but I did not write `docs/research/backup-provider.md`. My rules forbid writing report files, so the full doc text is below for you to save. Benchmarks are the weak part. Z.ai pricing, MiniMax docs, Kimi K3 pricing and Indonesia payments are only partly verified.

**Top 3 (all values are in the doc below)**
1. **Best quality, most reliable: Anthropic API key.** Same base URL, real Claude models, with no feature gaps. It is billed per token, so it costs the most.
2. **Best price/quality: Z.ai GLM Coding Plan.** It has the official Claude Code doc and a flat monthly plan, from $18/mo for Lite.
3. **Cheapest: DeepSeek.** `https://api.deepseek.com/anthropic` costs $0.30 in / $1.20 out per 1M tokens for `deepseek-flash` at peak, and half that off-peak.

**Main caveats**
- Anthropic says it does not support routing Claude Code to non-Claude models through any gateway.
- MiniMax and Kimi have a Claude Code setup, but I could not open their official pages. Kimi's `kimi-k3` per-token price is unverified.
- Bedrock and Vertex need an AWS or GCP account with a card. I could not confirm that Indonesian payment methods work for them.
- Indonesia payment: none of the providers' own pages confirmed Visa, Mastercard, GoPay or QRIS. Only third-party resellers mention QRIS.
- Benchmark numbers are vendor or blog figures, not independent runs.

# Backup provider research for Claude Code (checked 2026-12-20)

## Comparison

| Provider | Base URL | Model env values | Price per 1M in / out, or plan | Source |
|---|---|---|---|---|
| Anthropic API | default, no override | Claude names work as-is. Opus 5.5 is $4 / $20 and Sonnet 5.5 is $2 / $10. Haiku 5.5 is $0.10 / $0.50 for prompts up to 100k tokens. | pay-as-you-go, minimum top-up $5, credit card only | [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing) |
| Z.ai GLM | `https://api.z.ai/api/anthropic` | Opus and Sonnet set to `glm-5.4[1m]`, Haiku to `glm-5.3-flash[1m]` | API: GLM-5.4 $1.40 / $4.40, cached input $0.26. Coding Plan: Lite from $18/mo, with 2,000 credits per 5 hours and 10,000 per week. Pro and Max prices are unverified: blogs list $72/$160 or $80/$168. | [Z.ai Claude doc](https://docs.z.ai/devpack/tool/claude), [overview](https://docs.z.ai/devpack/overview), [pricing](https://docs.z.ai/guides/overview/pricing) |
| DeepSeek | `https://api.deepseek.com/anthropic` | `claude-opus*` maps to `deepseek-v4-pro`. `claude-sonnet*` and `claude-haiku*` map to `deepseek-flash`. Names not starting with `claude` return 400. | `deepseek-flash` $0.30 / $1.20 at peak, half off-peak. `deepseek-v4-pro` $1.32 / $3.96 at peak, half off-peak. Both have 1M context. No coding plan. | [Anthropic API guide](https://api-docs.deepseek.com/guides/anthropic_api), [pricing](https://api-docs.deepseek.com/quick_start/pricing) |
| Kimi (Moonshot) | `https://api.moonshot.ai/anthropic` | All tier vars, plus `CLAUDE_CODE_SUBAGENT_MODEL`, set to `kimi-k3[1m]` | Unverified. A blog says $3 / $15 for K3. The pricing page I fetched had empty tables. | [Kimi Claude Code guide](https://platform.kimi.ai/docs/guide/claude-code-kimi.md), [pricing page](https://platform.kimi.ai/docs/pricing/chat-k3) |
| MiniMax | `https://api.minimax.io/anthropic` | `MiniMax-M4` | M4 pay-as-you-go is $0.80 / $3.10. M Plan is Go $22, Explore $55, Build $132 and Scale $200 per month. These figures come from blogs only. | [DEV article](https://dev.to/aditi_gupta_8d81622a592aa/minimax-m4-in-claude-code-setup-real-cost-and-when-to-use-it-59jm), [search result](https://costgoat.com/pricing/minimax) |
| Alibaba Qwen | Coding Plan: `https://coding-intl.dashscope.aliyuncs.com/apps/anthropic`. Pay-as-you-go: `https://dashscope-intl.aliyuncs.com/apps/anthropic`. | Pay-as-you-go: `qwen3.7-max` for Opus and Sonnet, `qwen3.6-flash` for Haiku. Coding Plan: `qwen3.7-plus` for all slots. | The official page has no prices. A third-party repo lists Pro at $50/mo. | [Alibaba doc](https://www.alibabacloud.com/help/en/model-studio/claude-code-coding-plan), [repo](https://github.com/Alorse/cc-compatible-models) |
| OpenRouter | `https://openrouter.ai/api` (no `/v1`) | Claude names such as `anthropic/claude-sonnet-5[1m]`, or any other model ID | Pay-as-you-go, with a pass-through price | [OpenRouter doc](https://openrouter.ai/docs/guides/guides/claude-code-integration) |
| Bedrock | Native, no base URL: `CLAUDE_CODE_USE_BEDROCK=1`, `AWS_REGION` | `us.anthropic.claude-*` profile IDs | AWS billing | [Claude Code Bedrock doc](https://code.claude.com/docs/en/amazon-bedrock) |
| Vertex | Native: `CLAUDE_CODE_USE_VERTEX=1`, `CLOUD_ML_REGION`, `ANTHROPIC_VERTEX_PROJECT_ID` | `claude-sonnet-5` and similar | GCP billing | [Claude Code Vertex doc](https://code.claude.com/docs/en/google-vertex-ai) |

## Known issues
- **Anthropic gateway policy:** Anthropic does not support routing Claude Code to non-Claude models through a gateway ([LLM gateway doc](https://code.claude.com/docs/en/llm-gateway)).
- **DeepSeek:**
  - `cache_control` is ignored.
  - `deepseek-v4-pro` does not process images; it substitutes the text "[Unsupported Image]". `deepseek-flash` accepts images.
  - Tools with `type: "custom"` return 422.
  - `budget_tokens` and `mcp_servers` are ignored.
  - ([DeepSeek guide](https://api-docs.deepseek.com/guides/anthropic_api))
- **Alibaba:** a Coding Plan key only works with the Coding Plan URL (a mismatch gives 401). Auto permission mode can fail on the Token Plan ([Alibaba doc](https://www.alibabacloud.com/help/en/model-studio/claude-code-coding-plan)).
- **Kimi:** an unset Haiku, Fable or subagent variable breaks background tasks. `ANTHROPIC_API_KEY` must be removed. One blog says K2 models retire by end of December 2026 (unverified) ([Kimi guide](https://platform.kimi.ai/docs/guide/claude-code-kimi.md)).
- **OpenRouter:** only Anthropic's first-party provider is guaranteed to work. `ANTHROPIC_API_KEY` must be empty. Fast mode only works with pinned model IDs ([OpenRouter doc](https://openrouter.ai/docs/guides/guides/claude-code-integration)).
- **Bedrock:** WebSearch is not available there ([Bedrock doc](https://code.claude.com/docs/en/amazon-bedrock)).

## Quality figures (all unverified)
- DeepSeek V4 Pro: 80.6% SWE-bench Verified (vendor figure), 67.9 on Terminal-Bench 2.0, and about 55% on SWE-bench Pro.
- Kimi K3.1 Pro: 59.7% Terminal-Bench 4.1 on the leaderboard, against MiniMax's own claim of 68.2 for M4.
- MiniMax M4 on SWE-Marathon (its own report): 44.0 against Opus 72.5.
- Source: [search results](https://www.morphllm.com/best-open-source-coding-model-2026) and the DEV article above. I could not fetch the benchmark pages directly (HTTP 429).
- Treat every open-model number as rough.

## Payment from Indonesia
- Anthropic: credit card only ([pricing FAQ](https://platform.claude.com/docs/en/about-claude/pricing)).
- Chinese providers: unverified. Only resellers advertise QRIS, GoPay and Rupiah billing, for example [DataGo](https://datago.id/) and [MindRouter](https://mindrouter.io/en).
- Bedrock and Vertex: unverified.

## Ranked recommendation
- **Best quality:** Anthropic API key, then Bedrock or Vertex. Among open models, Kimi K3.1 or GLM-5.4 are the likely best, but their benchmark numbers are not verified.
- **Cheapest:** DeepSeek `deepseek-flash`, then MiniMax M4.
- **Simplest:** Anthropic API key (same base URL, change the token only), then Z.ai.

## Env values (no secrets)

**Anthropic API**
- `ANTHROPIC_BASE_URL=https://api.anthropic.com`
- `ANTHROPIC_AUTH_TOKEN=<console key>`
- Model vars: leave unset.

**Z.ai**
- `ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic`
- `ANTHROPIC_AUTH_TOKEN=<z.ai key>`
- `ANTHROPIC_DEFAULT_OPUS_MODEL=glm-5.4[1m]`
- `ANTHROPIC_DEFAULT_SONNET_MODEL=glm-5.4[1m]`
- `ANTHROPIC_DEFAULT_HAIKU_MODEL=glm-5.3-flash[1m]`
- Z.ai's doc also sets `API_TIMEOUT_MS=3000000`.

**DeepSeek**
- `ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic`
- `ANTHROPIC_AUTH_TOKEN=<key>`
- Model vars: leave Claude names so they map automatically. Otherwise set them to `deepseek-v4-pro` and `deepseek-flash`.
- The doc says `ANTHROPIC_API_KEY`; the token variable was not checked for DeepSeek.

## Global model env var conflict
Models are set globally, not per connection. A single set of model vars cannot serve both Claude and a backup.
- Anthropic (same base URL) and Bedrock/Vertex fit best when the vars are unset or hold Claude names.
- DeepSeek and OpenRouter accept Claude names through mapping.
- Z.ai, Kimi, MiniMax and Qwen need their own model names, so the manager must override those variables per connection.

## OpenCode
- It reads `AGENTS.md` first and falls back to `CLAUDE.md`. The global fallback is `~/.claude/CLAUDE.md` ([OpenCode rules](https://opencode.ai/docs/rules/)).
- Its providers page lists Anthropic (via Claude Agent), OpenRouter, Bedrock and Vertex. I did not verify Z.ai, DeepSeek, Moonshot, MiniMax or Alibaba there ([OpenCode providers](https://opencode.ai/docs/providers/)).
- The Z.ai plan names OpenCode as a supported tool ([Z.ai overview](https://docs.z.ai/devpack/overview)).

## Sources
- [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- [Claude Code LLM gateway doc](https://code.claude.com/docs/en/llm-gateway)
- [Claude Code Bedrock doc](https://code.claude.com/docs/en/amazon-bedrock)
- [Claude Code Vertex doc](https://code.claude.com/docs/en/google-vertex-ai)
- [Z.ai Claude Code doc](https://docs.z.ai/devpack/tool/claude)
- [Z.ai overview](https://docs.z.ai/devpack/overview)
- [Z.ai pricing](https://docs.z.ai/guides/overview/pricing)
- [DeepSeek Anthropic API guide](https://api-docs.deepseek.com/guides/anthropic_api)
- [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)
- [Kimi Claude Code guide](https://platform.kimi.ai/docs/guide/claude-code-kimi.md)
- [Alibaba Claude Code doc](https://www.alibabacloud.com/help/en/model-studio/claude-code-coding-plan)
- [OpenRouter Claude Code doc](https://openrouter.ai/docs/guides/guides/claude-code-integration)
- [OpenCode rules](https://opencode.ai/docs/rules/)
- [OpenCode providers](https://opencode.ai/docs/providers/)
- [cc-compatible-models repo](https://github.com/Alorse/cc-compatible-models)
- [DEV article on MiniMax M4](https://dev.to/aditi_gupta_8d81622a592aa/minimax-m4-in-claude-code-setup-real-cost-and-when-to-use-it-59jm)

File not saved: `/Users/bip/Projects/claude-manager/docs/research/backup-provider.md`