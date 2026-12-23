# How light the Workspace page is

`workspace.perf.ts` opens a real browser on a copy of its own (temporary home, own port, a stand-in Claude: `perf.claude.ts`) with 12 projects, 60 chats, 12 schedules and one chat of 500 messages with code, tables and tool steps. Run it by hand before and after a change to the chat, on the same machine:

```sh
bun scripts/build.ts --out dist/qa/claude-manager
bun test/perf/workspace.perf.ts --bin dist/qa/claude-manager
```

CI does not run it: milliseconds depend on the machine. What must not grow is counted in `test/web.workspace.light.test.tsx`.

## Numbers (MacBook, Apple silicon, 2026-12-23, #380)

| What | Before |
|---|---|
| Page code, script | 3693 KB in 2 files |
| Page code, style | 249 KB |
| Open the long chat (502 rows, median of 5) | 974 ms |
| - longest task while it opens | 778 ms |
| One key in the message box (median) | 4.5 ms |
| - slowest key | 9.9 ms |
| One streamed piece (532 pieces, median of 3) | 11.3 ms of the main thread |
| - the whole answer | 6178 ms, busy 97% |
| - longest task while it streams | 179 ms |
| Memory (JS heap) | 301 MB |
| Requests per minute, idle page | 91.0 |
