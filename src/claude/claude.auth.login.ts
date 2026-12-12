import { claudeBin, resetAuthCache } from "./claude.auth.ts";
import { LOGIN_TIMEOUT_MS, SIGN_IN_URL_HOSTS, type AuthView } from "./claude.auth.types.ts";
import { bareEnv, loginApplies } from "./connections.spawn.ts";
import { ownGroup, signalGroup } from "../machine/process.group.ts";

// The `claude auth login` child. It opens the owner's browser itself; we only surface the sign-in URL it prints. Its
// stdout may hold more than the URL, so it is parsed in memory and never logged or returned. stdin is piped and never
// written (no pasted codes). The child runs in its own process group so cancel and timeout also end its helpers.

const OUTPUT_CAP = 16_384;
const KILL_GRACE_MS = 2000;
// An OSC-8 hyperlink wraps its URL in ESC / BEL, which the pattern stops at, so one pattern finds both forms.
const URL_RE = /https?:\/\/[^\s\x1b\x07]+/g;

export type LoginView = AuthView["login"];
/** The login child: `stdout` to read the URL from, `exited` with its code, `kill` ending the whole process group. */
export interface LoginChild { stdout: ReadableStream<Uint8Array> | null; exited: Promise<number>; kill(): void }
export type LoginSpawn = (cmd: string[], env: Record<string, string | undefined>) => LoginChild;
export interface LoginDeps { spawn?: LoginSpawn; bin?: string; env?: Record<string, string | undefined>; timeoutMs?: number }
/** `connection`: custom endpoint, nothing to sign in to; `claude-missing`: no `claude` binary. */
export class LoginRefused extends Error {
  constructor(readonly code: "connection" | "claude-missing", message: string) {
    super(message);
  }
}

const spawnChild: LoginSpawn = (cmd, env) => {
  const proc = Bun.spawn(cmd, { env, stdin: "pipe", stdout: "pipe", stderr: "ignore", ...ownGroup() });
  const signal = (sig: NodeJS.Signals) => void signalGroup(proc.pid, sig); // false when already gone
  let grace: ReturnType<typeof setTimeout> | undefined;
  // Once the child is gone its group id may be reused, so the pending SIGKILL must not fire at it.
  void proc.exited.then(() => clearTimeout(grace), () => clearTimeout(grace));
  return {
    stdout: proc.stdout, exited: proc.exited,
    kill() {
      signal("SIGTERM");
      grace = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
      grace.unref();
    },
  };
};

/** The first URL in the child's output that is https on a SIGN_IN_URL_HOSTS host; null when none. */
export function signInUrl(text: string): string | null {
  for (const [raw] of text.matchAll(URL_RE)) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" && SIGN_IN_URL_HOSTS.includes(u.hostname)) return u.href;
    } catch {
      // not a URL; try the next
    }
  }
  return null;
}

let view: LoginView = { state: "idle", url: null };
let current: { child: LoginChild } | null = null; // the running child; a late exit of an old one is ignored

export const loginView = (): LoginView => ({ ...view });

/** Forgets the last login (tests). */
export const resetLogin = (): void => {
  current = null;
  view = { state: "idle", url: null };
};

async function readUrl(child: LoginChild, token: object): Promise<void> {
  if (!child.stdout) return;
  let text = "";
  const dec = new TextDecoder();
  try {
    for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
      if (current !== token) return;
      if (view.url) continue; // keep draining so the child never blocks on a full pipe
      text = (text + dec.decode(chunk, { stream: true })).slice(-OUTPUT_CAP);
      const url = signInUrl(text);
      if (url) view = { ...view, url };
    }
  } catch {
    // the pipe closed with the child; the exit code decides the outcome
  }
}

/**
 * Starts `claude auth login`, or joins the one waiting. Refused (LoginRefused) when the list holds only token connections, or for a missing binary.
 * Exit 0 refreshes the cached status and ends `done`; another exit is `failed` (`exited`); LOGIN_TIMEOUT_MS kills it (`timeout`).
 */
export function startLogin(d: LoginDeps = {}): LoginView {
  if (view.state === "waiting") return loginView();
  if (!loginApplies()) throw new LoginRefused("connection", "only token connections are listed; add a Claude login entry in Settings › Claude › Connections to sign in");
  const bin = d.bin ?? claudeBin();
  let child: LoginChild;
  try {
    child = (d.spawn ?? spawnChild)([bin, "auth", "login"], bareEnv(d.env ?? process.env));
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") throw new LoginRefused("claude-missing", `claude binary not found: ${bin}`);
    throw new Error(`start claude auth login (${bin}): ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  const token = { child };
  current = token;
  view = { state: "waiting", url: null };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, d.timeoutMs ?? LOGIN_TIMEOUT_MS);
  void readUrl(child, token);
  void child.exited.catch(() => -1).then((code) => {
    clearTimeout(timer);
    if (current !== token || view.state !== "waiting") return; // cancelled or replaced
    resetAuthCache();
    view = code === 0 ? { state: "done", url: null } : { state: "failed", url: null, reason: timedOut ? "timeout" : "exited" };
  });
  return loginView();
}

/** Cancels a waiting login (kills its process group); no-op otherwise. */
export function cancelLogin(): LoginView {
  if (view.state === "waiting" && current) {
    const { child } = current;
    current = null;
    view = { state: "cancelled", url: null };
    child.kill();
  }
  return loginView();
}
