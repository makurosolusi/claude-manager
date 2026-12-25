import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A process that left its group (setsid) still carries the run's sandbox. The profile allows reading one file made for
 * the run, the mark; "may read the mark, may not read its neighbour" is true of this run's processes and of no other.
 * Both files must exist: for a missing path the answer is "denied" for everyone.
 */

const PATH_FILTER = 1;
const NO_REPORT = 0x40000000;
const ROUNDS = 100;

const cstr = (text: string) => Buffer.from(`${text}\0`);

function load() {
  // sandbox_check is variadic. Apple arm64 takes variadic arguments from the stack, so five fillers use up the
  // registers and the path lands there; x86_64 takes it in the next register.
  const fillers = process.arch === "arm64" ? 5 : 0;
  const { i32, ptr: p } = FFIType;
  const sandbox = dlopen("/usr/lib/libSystem.B.dylib", {
    sandbox_check: { args: [i32, p, i32, ...Array<FFIType.ptr>(fillers).fill(p), p], returns: i32 },
    proc_listallpids: { args: [p, i32], returns: i32 },
    openpty: { args: [p, p, p, p, p], returns: i32 },
    close: { args: [i32], returns: i32 },
  }).symbols;
  const check = sandbox.sandbox_check as unknown as (...args: unknown[]) => number;
  return {
    ...sandbox,
    denied: (pid: number, path: Buffer) => check(pid, ptr(cstr("file-read-data")), PATH_FILTER | NO_REPORT, ...Array(fillers).fill(null), ptr(path)),
  };
}

let loaded: ReturnType<typeof load> | undefined;
const lib = () => (loaded ??= load());

/** A new mark and its neighbour, in a folder of their own. */
export async function makeMark(): Promise<{ path: string; remove: () => Promise<void> }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "cm-run-")));
  const path = join(dir, "mark");
  await Bun.write(path, "");
  await Bun.write(`${path}-not`, "");
  return { path, remove: () => rm(dir, { recursive: true, force: true }) };
}

export function isMarked(pid: number, mark: string): boolean {
  return lib().denied(pid, cstr(mark)) === 0 && lib().denied(pid, cstr(`${mark}-not`)) === 1;
}

function marked(mark: string): number[] {
  const pids = new Int32Array(20_000);
  const count = lib().proc_listallpids(ptr(pids), pids.byteLength);
  if (count <= 0 || count >= pids.length) throw new Error(`cannot list the processes to look for survivors (got ${count})`);
  return [...pids.subarray(0, count)].filter((pid) => pid > 1 && pid !== process.pid && isMarked(pid, mark));
}

/** Kills, each by its pid, every process still confined under `mark`; returns those that would not end. */
export async function endSurvivors(mark: string): Promise<number[]> {
  let left = marked(mark);
  for (let round = 0; left.length && round < ROUNDS; round++) {
    for (const pid of left) {
      // Asked again right before, as the pid may belong to another program by now; the tiny gap left is accepted.
      if (!isMarked(pid, mark)) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ESRCH" && code !== "EPERM") throw new Error(`toolbox: cannot kill survivor ${pid}: ${code}`, { cause: err });
      }
    }
    await Bun.sleep(10);
    left = marked(mark);
  }
  return left;
}

/** A terminal nobody types in, for the self-check and tests: the device a tool must not be able to open. */
export function ownTerminal(): { path: string; master: number; close: () => void } {
  const master = new Int32Array(1);
  const slave = new Int32Array(1);
  const name = Buffer.alloc(1024);
  if (lib().openpty(ptr(master), ptr(slave), ptr(name), null, null) !== 0) throw new Error("cannot open a terminal of our own");
  return {
    path: name.toString("utf8", 0, name.indexOf(0)),
    master: master[0]!,
    close: () => {
      lib().close(master[0]!);
      lib().close(slave[0]!);
    },
  };
}
