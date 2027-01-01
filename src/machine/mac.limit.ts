// macOS holds back a LaunchAgent without `ProcessType`, and everything it starts, for life. Every thread of such a
// process has base priority 20, also under full load; one of a free process has 31 or more.

const HELD_PRIORITY = 20;
const LIST_THREADS = 6; // PROC_PIDLISTTHREADS: u64 thread handles
const THREAD_INFO = 5; // PROC_PIDTHREADINFO: struct proc_threadinfo
const THREAD_INFO_BYTES = 112;
const PRIORITY_OFFSET = 40;
const MAX_THREADS = 256;

function loadReader() {
  const { dlopen, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { proc_pidinfo } = dlopen("/usr/lib/libproc.dylib", { proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" } }).symbols;
  /** The bytes written to `into`; 0 or less when the process or thread is gone or not ours. */
  return (pid: number, flavor: number, arg: bigint, into: BigUint64Array | DataView<ArrayBuffer>): number => proc_pidinfo(pid, flavor, arg, ptr(into), into.byteLength);
}
let reader: ReturnType<typeof loadReader> | null | undefined;

/** True when macOS holds `pid` back; false when it can't be told. Never throws. */
export function heldBack(pid: number): boolean {
  if (process.platform !== "darwin") return false;
  if (reader === undefined) {
    try {
      reader = loadReader();
    } catch (err) {
      reader = null;
      console.error(`machine: could not load libproc, the macOS limit is not looked at: ${(err as Error).message}`);
    }
  }
  if (!reader) return false;
  const threads = new BigUint64Array(MAX_THREADS);
  const count = Math.floor(reader(pid, LIST_THREADS, 0n, threads) / threads.BYTES_PER_ELEMENT);
  const info = new DataView(new ArrayBuffer(THREAD_INFO_BYTES));
  let highest: number | null = null;
  for (let i = 0; i < count; i++) {
    if (reader(pid, THREAD_INFO, threads[i]!, info) < THREAD_INFO_BYTES) continue; // the thread ended meanwhile
    highest = Math.max(highest ?? 0, info.getInt32(PRIORITY_OFFSET, true));
  }
  return highest !== null && highest <= HELD_PRIORITY;
}
