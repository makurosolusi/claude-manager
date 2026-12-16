import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hostDir, hostRealpathPath } from "./host.paths.ts";
import { hostLog } from "./host.state.ts";

// A stack sample of a wedged host, taken before autopilot stops it: the frozen main thread's stack is the evidence a restart destroys.

/** `sample` is cut off after this long: a diagnostic must never delay recovery. */
export const WEDGE_SAMPLE_TIMEOUT_MS = 10_000;
/** Seconds `sample` watches the process. */
const SAMPLE_SECONDS = 3;
/** Only this many newest wedge files are kept. */
export const WEDGE_SAMPLES_KEPT = 5;
const SAMPLE_BIN = "/usr/bin/sample";
const PREFIX = "host-wedge-";

/** What `captureWedgeSample` needs of the system; tests pass fakes. */
export interface SampleDeps {
  platform: string;
  dir: string;
  now: () => Date;
  log: (line: string) => void;
  /** Runs argv and resolves with its exit code, or "timeout" once `timeoutMs` passed (the process is then killed). */
  run: (argv: string[], timeoutMs: number) => Promise<number | "timeout">;
  list: (dir: string) => string[];
  remove: (path: string) => void;
  /** The host's last-realpath breadcrumb ("<iso> <path>"), or null when there is none. */
  crumb: () => string | null;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function runWithTimeout(argv: string[], timeoutMs: number): Promise<number | "timeout"> {
  const proc = Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => (proc.kill("SIGKILL"), resolve("timeout")), timeoutMs);
  });
  try {
    return await Promise.race([proc.exited, cut]);
  } finally {
    clearTimeout(timer);
  }
}

const REAL: SampleDeps = {
  platform: process.platform,
  dir: "",
  now: () => new Date(),
  log: hostLog,
  run: runWithTimeout,
  list: (dir) => readdirSync(dir),
  remove: (path) => rmSync(path, { force: true }),
  crumb: readCrumb,
};

function readCrumb(): string | null {
  try {
    return readFileSync(hostRealpathPath(), "utf8").trim() || null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; // the host never resolved a path, or tracking was off
    throw err;
  }
}

/** Deletes all but the WEDGE_SAMPLES_KEPT newest host-wedge files in `dir` (the iso name sorts by time). */
function prune(d: SampleDeps): void {
  const old = d.list(d.dir).filter((f) => f.startsWith(PREFIX) && f.endsWith(".txt")).sort().slice(0, -WEDGE_SAMPLES_KEPT);
  for (const f of old) d.remove(join(d.dir, f));
}

/**
 * macOS only: samples host `pid` for a few seconds into `<host dir>/host-wedge-<iso>.txt` and logs one line naming it.
 * Never throws and never waits past WEDGE_SAMPLE_TIMEOUT_MS: a missing or failing `sample` is logged and recovery goes on.
 * Returns the file, or null when none was written.
 */
export async function captureWedgeSample(pid: number, over: Partial<SampleDeps> = {}): Promise<string | null> {
  const d = { ...REAL, dir: hostDir(), ...over };
  if (d.platform !== "darwin") return null;
  const file = join(d.dir, `${PREFIX}${d.now().toISOString().replace(/:/g, "-")}.txt`);
  try {
    const crumb = d.crumb();
    if (crumb) d.log(`wedged host ${pid}: last path it resolved (it may be stuck opening it): ${crumb}`);
    const code = await d.run([SAMPLE_BIN, String(pid), String(SAMPLE_SECONDS), "-file", file], WEDGE_SAMPLE_TIMEOUT_MS);
    if (code !== 0) {
      d.log(`wedged host ${pid}: stack sample ${code === "timeout" ? `timed out after ${WEDGE_SAMPLE_TIMEOUT_MS / 1000} s` : `failed (exit ${code})`}; stopping it anyway`);
      return null;
    }
    d.log(`wedged host ${pid}: stack sample saved to ${file}`);
    prune(d);
    return file;
  } catch (err) {
    d.log(`wedged host ${pid}: stack sample not taken (${msg(err)}); stopping it anyway`);
    return null;
  }
}
