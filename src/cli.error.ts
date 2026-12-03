/**
 * Why a CliError happened; the dashboard API maps it to 400 / 404 / 409 / 500 ("server" = our own state, e.g. a broken
 * config.json, is at fault, not the request), plus 410 "gone" (an expired plan) and 423 "locked" (another run holds the lock).
 */
export type ErrorReason = "invalid" | "not_found" | "conflict" | "server" | "gone" | "locked";

/** HTTP status for each ErrorReason; the one map every API and the host socket use. */
export const REASON_STATUS: Record<ErrorReason, number> = { invalid: 400, not_found: 404, conflict: 409, server: 500, gone: 410, locked: 423 };

/** Error expected by the user (bad input, conflict); printed without stack. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
    readonly reason: ErrorReason = "invalid",
    /** Machine-readable cause for the UI (e.g. "claude-missing"), so it never has to match message text. */
    readonly code?: string,
  ) {
    super(message);
  }
}

export function formatError(err: unknown): string {
  if (err instanceof CliError) return `error: ${err.message}`;
  const e = err as { code?: string; message?: string; stack?: string };
  if (e?.code?.startsWith("ERR_PARSE_ARGS")) return `error: ${e.message}`;
  if (process.env.CLAUDE_MANAGER_DEBUG) return `error: ${e?.stack ?? String(err)}`;
  return `error: ${e?.message ?? String(err)}\n(set CLAUDE_MANAGER_DEBUG=1 for details)`;
}
