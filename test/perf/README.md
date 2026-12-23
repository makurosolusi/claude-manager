# How light the Workspace page is

`workspace.perf.ts` opens a real browser on a copy of its own (temporary home, own port, a stand-in Claude: `perf.claude.ts`) with 12 projects, 60 chats, 12 schedules and one chat of 500 messages with code, tables and tool steps. Run it by hand before and after a change to the chat, on the same machine:

```sh
bun scripts/build.ts --out dist/qa/claude-manager
bun test/perf/workspace.perf.ts --bin dist/qa/claude-manager
```

CI does not run it: milliseconds depend on the machine. What must not grow is counted in `test/web.workspace.light.test.tsx`.

## Numbers (MacBook, Apple silicon, 2026-12-23, #380)

Runs taken in turn. Before: median of 3. Rows kept (K2, K3, K7): median of 3. After (also no layout per table and code block): mean of 2, the third run was cut off. Measured before the branch was merged with main.

| What | Before | Rows kept | After |
|---|---|---|---|
| Open the long chat (502 rows) | 850 ms | 770 ms | 344 ms |
| - longest task while it opens | 603 ms | 555 ms | 142 ms |
| One key in the message box | 3.9 ms | 4.5 ms | 3.8 ms |
| One streamed piece (532 pieces), main thread | 12.0 ms | 3.2 ms | 2.8 ms |
| - busy while the answer comes | 97% | 27% | 24% |
| - longest task while it streams | 154 ms | 55 ms | 38 ms |
| Memory (JS heap) | 137 MB | 108 MB | 113 MB |

One run each: the page's script 3693 KB before, 3697 KB after; requests per minute of an idle page (120 s) 91.0 before, 70.5 after.

Tried and left out: every other page behind `lazy()` (K8) works in the compiled binary and cuts the first script from 3696 to 2180 KB, but the first paint stayed the same on this machine (104 and 112 ms). One reckoning of the sidebar with 12 projects and 60 chats (K9) takes 0.03 ms.
