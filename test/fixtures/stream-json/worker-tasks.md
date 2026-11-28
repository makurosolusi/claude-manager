# worker-tasks.jsonl provenance

A real `claude -p` 2.1.332 capture (PLAN/13 §2.3, run `live-workers`), logged in, `--model haiku`. It was redacted from `dist/qa/cm-spike/out/live-workers.raw.jsonl`:
- Paths are replaced with `/PROJ`, `/HOME` and `/TMP`.
- The session id is `{{SESSION_ID}}`, each turn's command uuid is `{{USER_UUID}}`, and the other line uuids are `0000…10xx`.
- The `init` lines keep only the generic keys, with MCP tools and the owner's agents removed.
- The `stream_event` and `rate_limit_event` lines are dropped.

Task ids, run ids, tool ids and message ids are the captured ones.

The cues group the run into these turns:
1. Turn 1 launches the background agent "sleeper one". Its subagent lines arrive after the result.
2. A `stop_task` gets `task_updated` with `patch.status:"killed"`, `task_notification` `stopped`, and a `success` ack with `response:{}`.
3. A second `stop_task` of the stopped task also gets a `success` ack. A third gets no ack, which tests use as the timeout case.
4. Turn 2 is queued while a task notification's turn runs. That turn's result has no `user_message_uuid`. Turn 2 then launches "sleeper two".
5. Turn 3: the model stops "sleeper two" with `TaskStop`.
6. Turn 4 is queued during another notification turn. `SendMessage` revives the agent with the same `task_id` and a new `run_id`, and it completes (`patch.status:"completed"`). Then one more unsolicited notification turn runs.

In the capture, the subagent's own `sleep 45` was blocked by the CLI, so its Bash `tool_result` is an error.
