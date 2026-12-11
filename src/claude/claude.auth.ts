import { hidden } from "../machine/process.group.ts";
import { resolveClaudeBin } from "./claude.bin.ts";
import type { AuthState } from "./claude.auth.types.ts";
import { withConnection } from "./connection.env.ts";
import { readConnection } from "./connection.store.ts";

// Sign-in state from `claude auth status`. The child's output holds the account e-mail: only `authMethod` is read
// from it, and nothing of it is logged or returned.

export const STATUS_TTL_MS = 30_000;
export const STATUS_TIMEOUT_MS = 10_000;
const EXIT_SIGNED_OUT = 1;

export interface AuthStatus { state: AuthState; method: string | null; checkedAt: string }
/** The host's answer: the status plus whether the host's own session has the keychain locked (a host started from ssh). */
export interface HostAuthStatus extends AuthStatus { locked: boolean }
/** Runs `cmd` and gives its exit code and stdout; rejects with the spawn error (`code: "ENOENT"` when missing) or on timeout. */
export type StatusRun = (cmd: string[], env: Record<string, string | undefined>, timeoutMs: number) => Promise<{ code: number; stdout: string }>;
export interface StatusDeps { run?: StatusRun; now?: () => Date; bin?: string; env?: Record<string, string | undefined> }

export const claudeBin = (): string => resolveClaudeBin().path;

/** True in an SSH session on macOS: the login keychain is locked there, so `claude auth status` cannot see a login made at the Mac's screen. */
export const sshKeychainLocked = (platform: string = process.platform, ssh: boolean = !!process.env.SSH_CONNECTION): boolean => platform === "darwin" && ssh;

const runChild: StatusRun = async (cmd, env, timeoutMs) => {
  const proc = Bun.spawn(cmd, { env, stdin: "ignore", stdout: "pipe", stderr: "ignore", ...hidden() });
  // Our own flag: Bun's `proc.killed` is also true after a normal exit, which would make every status a timeout.
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill(); }, timeoutMs);
  try {
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (timedOut) throw new Error(`timed out after ${timeoutMs} ms`);
    return { code, stdout };
  } finally {
    clearTimeout(timer);
  }
};

/** `authMethod` of a status JSON; null when absent or not JSON. Never touches the other fields. */
function methodOf(stdout: string): string | null {
  try {
    const m = (JSON.parse(stdout) as { authMethod?: unknown }).authMethod;
    return typeof m === "string" ? m : null;
  } catch {
    return null;
  }
}

let cached: AuthStatus | null = null;

/** Drops the cached status so the next read asks `claude` again (after a login ended, and in tests). */
export const resetAuthCache = (): void => {
  cached = null;
};

/**
 * The sign-in state: `connection` for a custom endpoint (no spawn), `missing` when the binary is not found, else from the
 * exit code of `claude auth status` (0 signed-in, 1 signed-out, anything else or a timeout `unknown`). Cached 30 s, except `missing`.
 */
export async function authStatus(d: StatusDeps = {}): Promise<AuthStatus> {
  const now = (d.now ?? (() => new Date()))();
  // "missing" is never reused: a Claude Code installed or located a moment ago must count at the next read.
  if (cached && cached.state !== "missing" && now.getTime() - Date.parse(cached.checkedAt) < STATUS_TTL_MS) return cached;
  const done = (state: AuthState, method: string | null = null): AuthStatus => (cached = { state, method, checkedAt: now.toISOString() });
  if (readConnection()?.mode === "custom") return done("connection");
  try {
    const out = await (d.run ?? runChild)([d.bin ?? claudeBin(), "auth", "status"], withConnection(d.env ?? process.env), STATUS_TIMEOUT_MS);
    if (out.code === 0) return done("signed-in", methodOf(out.stdout));
    return done(out.code === EXIT_SIGNED_OUT ? "signed-out" : "unknown");
  } catch (err) {
    return done((err as { code?: string }).code === "ENOENT" ? "missing" : "unknown");
  }
}

/** The `claude.auth` host verb: the status as the host sees it, and whether its session has the keychain locked. */
export const hostAuthStatus = async (): Promise<HostAuthStatus> => ({ ...(await authStatus()), locked: sshKeychainLocked() });
