import { ensureAgentBrowser } from "./browser.install.ts";
import { launchEnv } from "./browser.launch.ts";

/** Result of one agent-browser call. */
export interface RunResult {
  code: number;
  out: string;
  err: string;
}

/** Runs agent-browser with these args; `stdin` is for text that must stay off argv (see browser.secret.ts). Injected in tests. */
export type Runner = (argv: string[], stdin?: string) => Promise<RunResult>;

/**
 * The real runner: the pinned binary (installed on first use), our env (own runtime dir, no owner AGENT_BROWSER_*).
 * A failed install is not remembered: the next call tries again, so a long-running dashboard recovers.
 */
export function realRunner(ensure: () => Promise<string> = ensureAgentBrowser): Runner {
  let bin: Promise<string> | undefined;
  return async (argv, stdin) => {
    if (!bin) {
      const attempt = ensure();
      bin = attempt;
      attempt.catch(() => {
        if (bin === attempt) bin = undefined;
      });
    }
    const exe = await bin;
    const p = Bun.spawn([exe, ...argv], { env: launchEnv(), stdout: "pipe", stderr: "pipe", stdin: stdin === undefined ? "ignore" : new Blob([stdin]) });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out, err };
  };
}
