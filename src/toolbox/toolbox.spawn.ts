import { dirname, sep } from "node:path";
import { findHidden, hiddenByFolder, type HiddenEntries } from "./confine.hidden";
import { linuxArgv } from "./confine.linux";
import { macosConfinement } from "./confine.macos";
import { endSurvivors } from "./confine.survivors";
import { systemNet } from "./toolbox.proxy";
import type { ConfineSpec, Spawned, ToolboxDeps } from "./toolbox.types";

/** How long output may still arrive after the processes are gone. */
const DRAIN_MS = 500;
/** Prints the start mark from inside the confinement, then becomes the command. */
const STARTER = 'printf "%s\\n" "$1" >&2; shift; exec "$@"';

export const toolboxDeps: ToolboxDeps = {
  spawn: (argv, options) => Bun.spawn(argv, options) as unknown as Spawned,
  platform: process.platform,
  runtime: process.execPath,
  now: () => performance.now(),
  findBwrap: () => Bun.which("bwrap", { PATH: "/usr/bin:/bin:/usr/local/bin" }),
  sweep: endSurvivors,
  net: systemNet,
};

/** The whole environment of a tool: nothing is inherited. BUN_BE_BUN makes a compiled claude-manager binary act as `bun`. */
export function toolEnv(workDir: string, proxyUrl?: string): Record<string, string> {
  const proxy: Record<string, string> = proxyUrl ?{ HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, http_proxy: proxyUrl, https_proxy: proxyUrl } : {};
  return { PATH: "/usr/bin:/bin", HOME: workDir, TMPDIR: workDir, BUN_BE_BUN: "1", ...proxy };
}

/** The folders between `root` and `path`: moving one would take `path` along. */
function between(root: string, path: string): string[] {
  const out: string[] = [];
  for (let p = dirname(path); p.startsWith(root + sep); p = dirname(p)) out.push(p);
  return out;
}

/** `command` wrapped in this platform's confinement. Throws when there is none. */
export async function confinedArgv(deps: ToolboxDeps, spec: ConfineSpec, command: string[]): Promise<string[]> {
  if (deps.platform !== "darwin" && deps.platform !== "linux") throw new Error(`no confinement for platform ${deps.platform}`);
  const bwrap = deps.platform === "linux" ? deps.findBwrap() : null;
  if (deps.platform === "linux") {
    if (!bwrap) throw new Error("bwrap is not installed");
    if (spec.grant.network) throw new Error("tools with network are not supported on Linux yet");
  }
  const writable = spec.grant.project === "change" || (deps.platform === "linux" && spec.grant.project === "read");
  const roots = [spec.workDir, ...(writable && spec.projectDir ? [spec.projectDir] : [])];
  const hidden: HiddenEntries = { secrets: [], locked: [], targets: [] };
  const keep = new Set<string>();
  for (const root of roots) {
    const found = await findHidden(root);
    hidden.secrets.push(...found.secrets);
    hidden.locked.push(...found.locked);
    hidden.targets.push(...found.targets);
    const fixed = [...found.locked, ...found.targets, ...found.secrets.map((s) => s.path).filter(hiddenByFolder)];
    for (const path of fixed) for (const parent of between(root, path)) keep.add(parent);
  }
  if (bwrap) return linuxArgv(bwrap, spec, toolEnv(spec.workDir), hidden, command);
  return macosConfinement({ ...spec, lock: hidden.targets, keep: [...keep] }, command).argv;
}

export interface Captured {
  /** False when the confinement never got as far as starting the command. */
  started: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  ms: number;
  /** Processes of this run that could not be ended. */
  survivors: number[];
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // ESRCH: already gone. EPERM: macOS answers it for a group whose members have all exited but are not reaped.
    if (code !== "ESRCH" && code !== "EPERM") throw new Error(`toolbox: cannot kill ${pid}: ${code}`, { cause: err });
  }
}

/** Keeps at most `max` bytes and throws the rest away as it arrives, so the writer never blocks. */
function capture(stream: ReadableStream<Uint8Array>, max: number) {
  const reader = stream.getReader();
  const kept: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  let ended = false;
  const done = (async () => {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      const part = r.value.subarray(0, max - size);
      if (part.length < r.value.length) truncated = true;
      if (part.length) kept.push(part.slice());
      size += part.length;
    }
    ended = true;
  })();
  return {
    done,
    stop: () => {
      // Someone still holds the pipe: what they would have written is lost.
      if (!ended) truncated = true;
      return reader.cancel();
    },
    result: () => ({ text: Buffer.concat(kept).toString("utf8"), truncated }),
  };
}

export interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  timeoutMs: number;
  maxOutput: number;
  /** The run's sandbox mark, to find processes that left the group. */
  mark?: string;
  /** Aborting kills the run as a timeout does; survivors are still swept. */
  signal?: AbortSignal;
}

async function runCaptured(deps: ToolboxDeps, argv: string[], start: string, o: RunOptions): Promise<Captured> {
  const began = deps.now();
  const child = deps.spawn(argv, {
    cwd: o.cwd,
    env: o.env,
    stdin: o.stdin === undefined ? "ignore" : new TextEncoder().encode(o.stdin),
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  const out = capture(child.stdout, o.maxOutput);
  const err = capture(child.stderr, o.maxOutput + start.length + 1);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    kill(-child.pid);
  }, o.timeoutMs);
  const abort = () => kill(-child.pid);
  if (o.signal?.aborted) abort();
  else o.signal?.addEventListener("abort", abort, { once: true });
  const exitCode = await child.exited;
  o.signal?.removeEventListener("abort", abort);
  clearTimeout(timer);
  kill(-child.pid); // what the script left running in the background ends with it
  const survivors = o.mark && deps.platform === "darwin" ? await deps.sweep(o.mark) : [];
  const drain = setTimeout(() => void Promise.all([out.stop(), err.stop()]), DRAIN_MS);
  await Promise.all([out.done, err.done]);
  clearTimeout(drain);
  const stdout = out.result();
  const stderr = err.result();
  const started = stderr.text.includes(`${start}\n`);
  return {
    started,
    exitCode,
    stdout: stdout.text,
    stderr: stderr.text.replace(`${start}\n`, ""),
    truncated: stdout.truncated || stderr.truncated,
    timedOut,
    ms: deps.now() - began,
    survivors,
  };
}

/** Runs `command` confined to `spec` and tells whether it ever started. */
export async function runConfined(deps: ToolboxDeps, spec: ConfineSpec, command: string[], o: RunOptions): Promise<Captured> {
  const start = `cm-start-${crypto.randomUUID()}`;
  const argv = await confinedArgv(deps, spec, ["/bin/sh", "-c", STARTER, "sh", start, ...command]);
  return runCaptured(deps, argv, start, o);
}
