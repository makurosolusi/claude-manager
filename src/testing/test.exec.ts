import { CliError } from "../cli.error.ts";
import { countLine, type Plan } from "./test.runner.ts";

/** A test run is killed after this long unless `--timeout` says otherwise. */
export const DEFAULT_TIMEOUT_MIN = 15;
/** `nice` increment: the tests yield the CPU to everything else the owner is doing. */
const NICE_LEVEL = "10";
const MS_PER_MIN = 60_000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** The argv to execute: niced where `nice` exists (not on Windows). */
export const niced = (argv: string[], platform: string = process.platform): string[] =>
  platform === "win32" ? argv : ["nice", "-n", NICE_LEVEL, ...argv];

/** `--timeout` minutes as a positive number; default when absent. */
export function timeoutMs(flag: string | undefined): number {
  if (flag === undefined) return DEFAULT_TIMEOUT_MIN * MS_PER_MIN;
  const min = Number(flag);
  if (!Number.isFinite(min) || min <= 0) throw new CliError(`--timeout must be a number of minutes above 0, got "${flag}"`);
  return min * MS_PER_MIN;
}

/** Copies a stream to `sink` as it arrives and returns everything it carried. */
async function tee(stream: ReadableStream<Uint8Array>, sink: NodeJS.WriteStream): Promise<string> {
  const dec = new TextDecoder();
  let all = "";
  for await (const chunk of stream) {
    const text = dec.decode(chunk, { stream: true });
    all += text;
    sink.write(text);
  }
  return all;
}

/**
 * Runs the plan in `cwd`, niced and under a timeout, streaming its output; prints the test count it reported.
 * A signal to this process stops the child first, so the caller's lock is released by a normal return, never left behind.
 * Returns the exit code (130 when interrupted, 124 on timeout).
 */
export async function execPlan(plan: Plan, cwd: string, limitMs: number): Promise<number> {
  const argv = niced(plan.argv);
  console.log(`test: running ${plan.runner}: ${plan.argv.join(" ")}`);
  const child = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  let stop: "timeout" | "signal" | null = null;
  const kill = (why: "timeout" | "signal") => { stop ??= why; child.kill("SIGTERM"); };
  const timer = setTimeout(() => kill("timeout"), limitMs);
  const onSignal = () => kill("signal");
  for (const s of SIGNALS) process.on(s, onSignal);
  try {
    const [out, err, code] = await Promise.all([tee(child.stdout, process.stdout), tee(child.stderr, process.stderr), child.exited]);
    if (stop === "timeout") {
      console.error(`test: stopped after ${Math.round(limitMs / MS_PER_MIN * 10) / 10} min (the limit; raise it with --timeout <minutes>)`);
      return 124;
    }
    if (stop === "signal") return 130;
    const count = countLine(plan.runner, `${out}\n${err}`);
    console.log(`test: ${count ?? "the runner reported no test count"} (exit ${code})`);
    return code;
  } finally {
    clearTimeout(timer);
    for (const s of SIGNALS) process.off(s, onSignal);
  }
}
