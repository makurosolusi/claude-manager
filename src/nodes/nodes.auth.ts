import { authStatus, sshKeychainLocked, STATUS_TIMEOUT_MS, type AuthStatus } from "../claude/claude.auth.ts";
import type { AuthState } from "../claude/claude.auth.types.ts";
import { hostCall, HostCallError, pingHost } from "../host/host.client.ts";

// The sign-in fact of `nodes status --json`. The laptop runs that command over ssh, and on macOS an ssh session cannot read the
// login keychain, so `claude auth status` there says "not logged in" for a Mac that is. The node's own host runs in the user's
// login session and sees the keychain: it is asked first. Without it, a signed-out answer from inside a locked ssh session is
// reported as unknown (null), never as a wrong false.

/** How long `nodes status` waits for the host's ping. */
export const HOST_PING_MS = 1500;
/** The host may spawn `claude auth status` (up to STATUS_TIMEOUT_MS) before it answers. */
const HOST_AUTH_MS = STATUS_TIMEOUT_MS + 1000;
const UNKNOWN_VERB = 400;

/** Seams for tests: the host ping, the host's answer, the local check and the keychain fact. */
export interface NodeAuthDeps {
  ping?: () => Promise<boolean>;
  hostAuth?: () => Promise<AuthStatus>;
  local?: () => Promise<AuthStatus>;
  keychainLocked?: boolean;
}

/** true = managers can sign in (account or custom API), false = they cannot, null = not known. */
const signedIn = (s: AuthState): boolean | null => (s === "signed-in" || s === "connection" ? true : s === "signed-out" || s === "missing" ? false : null);

/** Whether the host runs, and Claude's sign-in as the host sees it (see the file comment). */
export async function nodeClaudeState(d: NodeAuthDeps = {}): Promise<{ hostRunning: boolean; claudeSignedIn: boolean | null }> {
  const hostRunning = await (d.ping ?? (async () => (await pingHost({ timeoutMs: HOST_PING_MS })) !== null))();
  if (hostRunning) {
    try {
      const s = await (d.hostAuth ?? (() => hostCall<AuthStatus>({ verb: "claude.auth", args: {} }, { timeoutMs: HOST_AUTH_MS })))();
      return { hostRunning, claudeSignedIn: signedIn(s.state) };
    } catch (err) {
      // An older host without the verb answers 400 at once: ask here instead. Any other failure (timeout, crash) is unknown.
      if (!(err instanceof HostCallError && err.status === UNKNOWN_VERB)) return { hostRunning, claudeSignedIn: null };
    }
  }
  const local = await (d.local ?? (() => authStatus()))();
  const locked = d.keychainLocked ?? sshKeychainLocked();
  return { hostRunning, claudeSignedIn: local.state === "signed-out" && locked ? null : signedIn(local.state) };
}
