import { authStatus, sshKeychainLocked, type AuthStatus, type HostAuthStatus } from "../claude/claude.auth.ts";
import type { AuthState } from "../claude/claude.auth.types.ts";
import { hostCall, HostCallError, pingHost } from "../host/host.client.ts";

// The sign-in fact of `nodes status --json`. The laptop runs that command over ssh, and on macOS an ssh session cannot read the
// login keychain, so `claude auth status` there says "not logged in" for a Mac that is. The node's own host normally runs in the
// user's login session and sees the keychain: it is asked first. A signed-out or missing answer from a session with the keychain
// locked (this one, or a host that was itself started from ssh) is reported as unknown (null), never as a wrong false.

/** The ping and the host's answer together get this long, well inside the laptop's status timeout; then the answer is unknown. */
export const HOST_BUDGET_MS = 6000;
/** How long `nodes status` waits for the host's ping (within HOST_BUDGET_MS). */
export const HOST_PING_MS = 1500;
const UNKNOWN_VERB = 400;

/** Seams for tests: the host ping and answer (each given its timeout), the local check, the keychain fact and the clock. */
export interface NodeAuthDeps {
  ping?: (timeoutMs: number) => Promise<boolean>;
  hostAuth?: (timeoutMs: number) => Promise<Partial<HostAuthStatus> & AuthStatus>;
  local?: () => Promise<AuthStatus>;
  keychainLocked?: boolean;
  now?: () => number;
}

/** true = managers can sign in (account or custom API), false = they cannot, null = not known (a locked keychain hides both a login and the binary's PATH). */
const signedIn = (s: AuthState, locked: boolean): boolean | null =>
  s === "signed-in" || s === "connection" ? true : s === "signed-out" || s === "missing" ? (locked ? null : false) : null;

const realPing = async (timeoutMs: number) => (await pingHost({ timeoutMs })) !== null;
const realHostAuth = (timeoutMs: number) => hostCall<HostAuthStatus>({ verb: "claude.auth", args: {} }, { timeoutMs });

/** Whether the host runs, and Claude's sign-in as the host sees it (see the file comment). */
export async function nodeClaudeState(d: NodeAuthDeps = {}): Promise<{ hostRunning: boolean; claudeSignedIn: boolean | null }> {
  const now = d.now ?? Date.now;
  const start = now();
  const hostRunning = await (d.ping ?? realPing)(HOST_PING_MS);
  if (hostRunning) {
    const left = HOST_BUDGET_MS - (now() - start);
    if (left <= 0) return { hostRunning, claudeSignedIn: null };
    try {
      const s = await (d.hostAuth ?? realHostAuth)(left);
      return { hostRunning, claudeSignedIn: signedIn(s.state, s.locked === true) };
    } catch (err) {
      // An older host without the verb answers 400 at once: ask here instead. Any other failure (timeout, crash) is unknown.
      if (!(err instanceof HostCallError && err.status === UNKNOWN_VERB)) return { hostRunning, claudeSignedIn: null };
    }
  }
  const local = await (d.local ?? (() => authStatus()))();
  return { hostRunning, claudeSignedIn: signedIn(local.state, d.keychainLocked ?? sshKeychainLocked()) };
}
