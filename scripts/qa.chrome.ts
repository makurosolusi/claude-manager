import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Headless Chrome for browser QA. QA scenarios must start Chrome through `launchQaChrome` so every instance is recorded
 * in dist/qa/chrome.pids.json and a forgotten one is reaped (on the next launch, or via `reapQaChrome`) instead of leaking.
 */
export interface QaChrome { pid: number; port: number; profile: string; startedAt: number }

/** Side effects, injectable so tests never touch real processes. */
export interface QaChromeDeps {
  /** The full command line of `pid`, or undefined when no such process exists. */
  commandOf: (pid: number) => Promise<string | undefined>;
  kill: (pid: number) => void;
  now: () => number;
  /** Path of the pids file. */
  pidsFile: string;
}

const HOUR_MS = 3_600_000;
const QA_DIR = join(import.meta.dir, "..", "dist", "qa");
const CHROME_CANDIDATES = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "google-chrome", "chromium", "chrome"];

export const defaultDeps: QaChromeDeps = {
  async commandOf(pid) {
    const proc = Bun.spawn(["ps", "-o", "command=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    const out = (await new Response(proc.stdout).text()).trim();
    return (await proc.exited) === 0 && out ? out : undefined;
  },
  kill: (pid) => process.kill(pid, "SIGTERM"),
  now: Date.now,
  pidsFile: join(QA_DIR, "chrome.pids.json"),
};

function load(deps: QaChromeDeps): QaChrome[] {
  if (!existsSync(deps.pidsFile)) return [];
  try {
    return JSON.parse(readFileSync(deps.pidsFile, "utf8")) as QaChrome[];
  } catch (err) {
    // A corrupt record only loses track of old instances; start over rather than block QA.
    console.warn(`qa.chrome: ignoring unreadable ${deps.pidsFile}: ${(err as Error).message}`);
    return [];
  }
}

function save(deps: QaChromeDeps, entries: QaChrome[]): void {
  mkdirSync(dirname(deps.pidsFile), { recursive: true });
  writeFileSync(deps.pidsFile, `${JSON.stringify(entries, null, 2)}\n`);
}

/** True when the live process still runs with the recorded profile, so a recycled pid is never killed. */
async function stillOurs(entry: QaChrome, deps: QaChromeDeps): Promise<boolean> {
  return ((await deps.commandOf(entry.pid)) ?? "").includes(`--user-data-dir=${entry.profile}`);
}

/** Kills recorded instances older than `maxAgeMs` that still match their profile, prunes the file; returns the pids killed. */
export async function reapQaChrome(maxAgeMs = HOUR_MS, deps: QaChromeDeps = defaultDeps): Promise<number[]> {
  const killed: number[] = [];
  const keep: QaChrome[] = [];
  for (const entry of load(deps)) {
    if (deps.now() - entry.startedAt < maxAgeMs) {
      keep.push(entry);
      continue;
    }
    if (await stillOurs(entry, deps)) {
      deps.kill(entry.pid);
      killed.push(entry.pid);
    }
  }
  save(deps, keep);
  return killed;
}

/** Stops one recorded instance (only if its command line still matches) and drops it from the file. */
export async function stopQaChrome(pid: number, deps: QaChromeDeps = defaultDeps): Promise<boolean> {
  const entries = load(deps);
  const entry = entries.find((e) => e.pid === pid);
  if (!entry) return false;
  const ours = await stillOurs(entry, deps);
  if (ours) deps.kill(pid);
  save(deps, entries.filter((e) => e !== entry));
  return ours;
}

/** Reaps stale instances, then starts headless Chrome on `port` with `profileDir` (default: a fresh dist/qa temp dir) and records it. */
export async function launchQaChrome(opts: { port: number; profileDir?: string }, deps: QaChromeDeps = defaultDeps): Promise<QaChrome> {
  await reapQaChrome(HOUR_MS, deps);
  mkdirSync(QA_DIR, { recursive: true });
  const profile = opts.profileDir ?? mkdtempSync(join(QA_DIR, "chrome-profile-"));
  const bin = process.env.CHROME_BIN ?? CHROME_CANDIDATES.find((c) => c.startsWith("/") && existsSync(c)) ?? "google-chrome";
  const proc = Bun.spawn([bin, "--headless=new", `--remote-debugging-port=${opts.port}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  proc.unref();
  const entry: QaChrome = { pid: proc.pid, port: opts.port, profile, startedAt: deps.now() };
  save(deps, [...load(deps), entry]);
  return entry;
}
