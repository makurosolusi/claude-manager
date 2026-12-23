# Less work for the owner: twelve places that still hand him a chore (T-1152)

2026-12-23. Found by reading the code with one question: what must he do, decide, read, wait for or remember? Nothing was run. Numbers 8 and 12 rest on a search only; check them first. Paths are under `src/`.

| # | Today | By itself | Watch out |
|---|---|---|---|
| 1 | `host/connection.failover.ts:222`: the connection drops after a tool ran, "check its work, then send it again" | one note to the manager: check what was done, go on | double work: once, never a resend of his message |
| 2 | `host/turn.error.classify.ts:147`: "then send it again" | the same note, once | loops |
| 3 | `tasks/tasks.finish.ts:288`: finished requests are closed by hand | close with Undo when the evidence is strong | work that is not done; security review |
| 4 | `host/approvals.ts:80`: refused after 60 minutes, then asked again | the card stays; a late yes counts once, for exactly the same input | a stale command; security review |
| 5 | `host/crash.recovery.ts:49`: a crash during `git status` waits for Resume | read-only git goes on by itself | a wrong sort: a git that writes keeps waiting |
| 6 | `host/manager.lifecycle.ts:181`: "Wait for one to finish, or stop one" | the message waits in line and starts by itself | order |
| 7 | `web/components/shell.system.tsx:42`: "restart the dashboard when your open terminals are done" | restarts when no terminal is open | check again right before |
| 8 | `host/job.tick.ts:161`: a failed job waits for Run again | one retry, only when no tool changed anything | double effects |
| 9 | `web/components/claude.plugins.tsx:16`: "type /reload-plugins" | the chat reloads when it is idle | a cut context |
| 10 | `host/health.claude.ts:51`: set PATH or uninstall | use the newest version, with Undo | a broken version |
| 11 | `web/components/devices.pair.tsx:51`: "Restart the dashboard to use it" | work the address out again | only addresses of this computer |
| 12 | `web/lib/voice.abilities.ts:31`: "Voice needs a key first" | speak with the voice of macOS; listening still needs a key | quality |

**Order**
1. Now: 7 and 11 (one task), 8 (one task). Small, no rights touched.
2. After the full-chat host work, which is in the same files: 1, 2 and 5, then 6.
3. Then 9, 10 and 12.
4. Last, each with a security review before it is installed: 3 and 4. They loosen something that is strict on purpose.

**Also seen:** the three clicks to link Telegram can be one; "Open Connections" can be a one-click switch (`health.ts:139`); a taken port can move by itself (`remote.forwards.tsx:43`); `secret.store.note.tsx:13` and `agent.banner.tsx:6` show commands to type.

**Stays his:** money, what can't be undone, tokens, pairing codes, and the permission windows of macOS.
