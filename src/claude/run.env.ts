// Markers on claude-manager's own runs. No imports: the per-tool hook reaches this file and must stay light.

/** Env var set on the summarizer's own runs: their lifecycle hooks must do nothing. */
export const BRAIN_RUN_ENV = "CLAUDE_MANAGER_BRAIN_RUN";
