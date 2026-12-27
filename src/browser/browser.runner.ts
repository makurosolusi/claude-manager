import { pinnedAgentBrowser } from "./browser.install.ts";
import { launchEnv } from "./browser.launch.ts";
import { isSessionId, readSession } from "./browser.registry.ts";

/** Result of one agent-browser call. */
export interface RunResult {
  code: number;
  out: string;
  err: string;
}

/** Runs agent-browser with these args; `stdin` is for text that must stay off argv (see browser.secret.ts). Injected in tests. */
export type Runner = (argv: string[], stdin?: string, opts?: { pageTimeoutMs?: number }) => Promise<RunResult>;

/**
 * Longest one agent-browser call may run before the runner kills it. Generous on purpose: the slowest legitimate
 * calls (first launch of Chrome, an agent's `wait`, a slow page load) are bounded by agent-browser's own timeouts,
 * well under this. It only has to end a call that hangs for good, so a session is not stuck behind it forever.
 */
export const RUNNER_TIMEOUT_MS = 120_000;
/** Exit code of a call the runner killed (the same one timeout(1) uses). */
export const RUNNER_TIMEOUT_CODE = 124;

/** What agent-browser 0.45.1 prints when a call sends another page timeout than the one before; ours to know, not the caller's. */
const TIMEOUT_NOTICE_RE = /^⚠ default-timeout: .*\n?/gm;

/** The doctor's throwaway sessions have no record. */
const THROWAWAY_RE = /^b-(?:probe|check)-/;

/**
 * The session id of a command that must not run: ours, and closed or closing. agent-browser starts a new daemon for
 * any command whose session has none, and nothing would know that browser. `close` always passes.
 */
function goneSession([flag, id, verb]: string[]): string | null {
  if (flag !== "--session" || !id || verb === "close" || THROWAWAY_RE.test(id) || !isSessionId(id)) return null;
  const rec = readSession(id);
  return rec && !(rec.closing && Date.now() - rec.closing < RUNNER_TIMEOUT_MS) ? null : id;
}

/**
 * The real runner: the pinned binary (installed on first use, its version not re-run per call), our env (own runtime dir, no owner AGENT_BROWSER_*).
 * A failed install is not remembered: the next call tries again, so a long-running dashboard recovers.
 * A call that outlives `timeoutMs` has its own child killed (by handle, never by name) and ends with code 124.
 */
export function realRunner(ensure: () => Promise<string> = pinnedAgentBrowser, timeoutMs = RUNNER_TIMEOUT_MS): Runner {
  let bin: Promise<string> | undefined;
  return async (argv, stdin, opts) => {
    if (!bin) {
      const attempt = ensure();
      bin = attempt;
      attempt.catch(() => {
        if (bin === attempt) bin = undefined;
      });
    }
    const exe = await bin;
    // Judged right before the spawn: the first call may wait for the install.
    const gone = goneSession(argv);
    if (gone) return { code: 1, out: "", err: `browser session ${gone} was closed` };
    const p = Bun.spawn([exe, ...argv], { env: launchEnv(process.env, opts?.pageTimeoutMs), stdout: "pipe", stderr: "pipe", stdin: stdin === undefined ? "ignore" : new Blob([stdin]) });
    const done = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]).then(([out, err, code]): RunResult => ({ code, out, err: err.replace(TIMEOUT_NOTICE_RE, "") }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Not waiting for the pipes after the kill: a grandchild (the daemon) may hold them open.
    const expired = new Promise<RunResult>((res) => {
      timer = setTimeout(() => {
        p.kill("SIGKILL");
        res({ code: RUNNER_TIMEOUT_CODE, out: "", err: `agent-browser timed out after ${timeoutMs} ms and was stopped` });
      }, timeoutMs);
    });
    try {
      return await Promise.race([done, expired]);
    } finally {
      clearTimeout(timer);
    }
  };
}
