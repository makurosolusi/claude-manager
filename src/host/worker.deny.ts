/** What a worker (subagent) is told when its permission prompt is denied: workers never ask the owner, they report to their manager. Light on purpose: the hook fast path imports it. */
export const WORKER_PROMPT_DENY =
  "claude-manager: workers don't ask the owner. Stop this step and report to your manager the exact command and why; your manager can grant it or take it to the owner.";
