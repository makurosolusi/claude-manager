# worker-tasks.jsonl provenance

UNVERIFIED and synthetic. Nobody captured it from a logged-in `claude -p` run. It follows the Agent SDK docs: the `system/task_started|task_progress|task_updated|task_notification` lines (`task_id`, `tool_use_id`, `status`, `summary`, `usage`), a background Agent `tool_result` with `async_launched` and `agentId: <id>`, and subagent lines that carry `parent_tool_use_id` and `agent_id`. The `stop_task` control request and its success and error acks are also unverified.

After the turn, the fixture acks the first `stop_task` with success and then reports the task stopped. It answers the second with an error ack and ignores any third one, which tests use as the timeout case.
