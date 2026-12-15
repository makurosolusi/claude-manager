import { ensureAgentBrowser } from "./browser.install.ts";
import { launchEnv } from "./browser.launch.ts";

/** Result of one agent-browser call. */
export interface RunResult {
  code: number;
  out: string;
  err: string;
}

/** Runs agent-browser with these args; injected in tests. */
export type Runner = (argv: string[]) => Promise<RunResult>;

/**
 * The real runner: the pinned binary (installed on first use), our env (own runtime dir, no owner AGENT_BROWSER_*).
 * A failed install is not remembered: the next call tries again, so a long-running dashboard recovers.
 */
export function realRunner(ensure: () => Promise<string> = ensureAgentBrowser): Runner {
  let bin: Promise<string> | undefined;
  return async (argv) => {
    if (!bin) {
      const attempt = ensure();
      bin = attempt;
      attempt.catch(() => {
        if (bin === attempt) bin = undefined;
      });
    }
    const exe = await bin;
    const p = Bun.spawn([exe, ...argv], { env: launchEnv(), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out, err };
  };
}
