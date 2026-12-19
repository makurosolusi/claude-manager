# Research: a manager that keeps learning without using up context (T-510)

Source: architect review 2026-12-19 (r-a3c90106).

- Memory kept in files outside the context window, plus clearing stale tool results, is what Anthropic recommends. It reports +39% with memory and context editing together, +29% with context editing alone: https://claude.com/blog/context-management
- Mem0 extracts facts, then for each one picks ADD, UPDATE, DELETE or NOOP. It answered from about 1.8k tokens against 26k for the full context. A secondary source reports about 20% of merges silently losing details: https://www.alphaxiv.org/abs/2504.19413 , https://www.emergentmind.com/topics/mem0
- Generative Agents rank memories by recency (exponential decay), importance and relevance, and store reflections as memories: https://dl.acm.org/doi/fullHtml/10.1145/3586183.3606763
- Reflexion turns feedback into written lessons, ExpeL draws insights from pairs of successes and failures, and Voyager keeps a library of verified skills: https://github.com/jjakimoto/research-issues/issues/1683 , https://arxiv.org/html/2609.01597.pdf
- Claude Code auto memory loads a short index (200 lines) and reads topic files on demand: https://mem0.ai/library/coding-agents/how-memory-works-in-claude-code (third-party, not verified against Anthropic docs)
- What this means here: keep injection small and fixed and search on demand (already true). Merges must not lose numbers or negations. Learn only from verified outcomes. Show the owner a trend.

## Current state in claude-manager

1. **Learning loops today:** worker lessons are learned automatically from wrong claims and watchdog loops. The brain summarizer runs on each checkpoint (at most $0.05 per call). Daily hygiene archives stale notes and merges duplicates, and a note's uses count only when it is searched. Owner preferences are never captured on their own: summarizer candidates carry no evidence (`brain.summarize.ts:46-67`), so the owner-words approval never fires and they expire after 14 days.
2. **Context spent:** startup injection is capped (`BRAIN_BUDGET` 3600 chars, brain cut at 6000, whole SessionStart at 10000, worker lessons at 400), so it does not grow. The uncapped spend is `brain_search`: it returns every hit as full JSON, archive included (`brain.memory.ts:43-52`, `mcp.brain.ts:50-53`).
3. **Weakest gaps:** owner corrections are not captured; consolidation only merges near-copies; the lessons `injected` counter is never written, so nothing shows whether a lesson helped; the web has no learning signal; only loop episodes become lessons.
