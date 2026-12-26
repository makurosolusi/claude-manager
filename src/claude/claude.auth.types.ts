/** Shapes of Claude sign-in state for `/api/claude/auth*`; no credential or e-mail ever appears here. */
export type AuthState = "signed-in" | "signed-out" | "connection" | "missing" | "unknown";
export type LoginState = "idle" | "waiting" | "done" | "failed" | "cancelled";

export interface AuthView {
  state: AuthState;
  /** `authMethod` from `claude auth status` (e.g. "claude.ai"); null when not signed in. */
  method: string | null;
  checkedAt: string;
  /** Set on `signed-out` when a message may still be answered (locked ssh keychain, or a token connection is listed). */
  mayAnswer?: true;
  login: { state: LoginState; url: string | null; reason?: "timeout" | "exited" };
}

/** Only a login URL on one of these hosts is surfaced (verified on Claude Code 2.1.335; `--console` uses the second). */
export const SIGN_IN_URL_HOSTS: readonly string[] = ["claude.ai", "console.anthropic.com"];
/** A login that has not finished by then is killed. */
export const LOGIN_TIMEOUT_MS = 600_000;
