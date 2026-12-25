import { findHidden, linuxArgv } from "./confine.linux";
import { macosConfinement } from "./confine.macos";
import type { ConfineSpec, Spawned, SpawnFn, ToolboxDeps } from "./toolbox.types";

/** How long output may still arrive after the process group is gone, from a process that left the group. */
const DRAIN_MS = 500;

export const toolboxDeps: ToolboxDeps = {
  spawn: (argv, options) => Bun.spawn(argv, options) as unknown as Spawned,
  platform: process.platform,
  runtime: process.execPath,
  now: () => performance.now(),
  findBwrap: () => Bun.which("bwrap", { PATH: "/usr/bin:/bin:/usr/local/bin" }),
};

/** The whole environment of a tool: nothing is inherited. BUN_BE_BUN makes a compiled claude-manager binary act as `bun`. */
export function toolEnv(workDir: string): Record<string, string> {
  return { PATH: "/usr/bin:/bin", HOME: workDir, TMPDIR: workDir, BUN_BE_BUN: "1" };
}

/** `command` wrapped in this platform's confinement. Throws when there is none. */
export async function confinedArgv(deps: ToolboxDeps, spec: ConfineSpec, command: string[]): Promise<string[]> {
  if (deps.platform === "darwin") return macosConfinement(spec, command).argv;
  if (deps.platform !== "linux") throw new Error(`no confinement for platform ${deps.platform}`);
  const bwrap = deps.findBwrap();
  if (!bwrap) throw new Error("bwrap is not installed");
  const hidden = await findHidden(spec.workDir);
  if (spec.grant.project !== "none" && spec.projectDir) {
    const project = await findHidden(spec.projectDir);
    hidden.secrets.push(...project.secrets);
    hidden.locked.push(...project.locked);
  }
  return linuxArgv(bwrap, spec, toolEnv(spec.workDir), hidden, command);
}

export interface Captured {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  ms: number;
}

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // ESRCH: already gone. EPERM: macOS answers it for a group whose members have all exited but are not reaped.
    if (code !== "ESRCH" && code !== "EPERM") throw new Error(`toolbox: cannot kill process group ${pid}: ${code}`, { cause: err });
  }
}

/** Keeps at most `max` bytes and throws the rest away as it arrives, so the writer never blocks. */
function capture(stream: ReadableStream<Uint8Array>, max: number) {
  const reader = stream.getReader();
  const kept: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  const done = (async () => {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      const part = r.value.subarray(0, max - size);
      if (part.length < r.value.length) truncated = true;
      if (part.length) kept.push(part.slice());
      size += part.length;
    }
  })();
  return {
    done,
    stop: () => reader.cancel(),
    result: () => ({ text: Buffer.concat(kept).toString("utf8"), truncated }),
  };
}

export async function runCaptured(
  deps: { spawn: SpawnFn; now: () => number },
  argv: string[],
  o: { cwd: string; env: Record<string, string>; stdin?: string; timeoutMs: number; maxOutput: number },
): Promise<Captured> {
  const started = deps.now();
  const child = deps.spawn(argv, {
    cwd: o.cwd,
    env: o.env,
    stdin: o.stdin === undefined ? "ignore" : new TextEncoder().encode(o.stdin),
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  const out = capture(child.stdout, o.maxOutput);
  const err = capture(child.stderr, o.maxOutput);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup(child.pid);
  }, o.timeoutMs);
  const exitCode = await child.exited;
  clearTimeout(timer);
  killGroup(child.pid); // what the script left running in the background ends with it
  const drain = setTimeout(() => void Promise.all([out.stop(), err.stop()]), DRAIN_MS);
  await Promise.all([out.done, err.done]);
  clearTimeout(drain);
  const stdout = out.result();
  const stderr = err.result();
  return { exitCode, stdout: stdout.text, stderr: stderr.text, truncated: stdout.truncated || stderr.truncated, timedOut, ms: deps.now() - started };
}
