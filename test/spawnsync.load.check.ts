import { childIdentity, processStartMs } from "../src/host/chat.stdio.ts";
import { listProcesses, processCommand } from "../src/host/crash.recovery.ts";
import { isHostProcess } from "../src/host/host.ensure.ts";

// test-only: the host's own spawnSync paths (chat.stdio, crash.recovery, host.ensure), called again and again while
// BUSY children burn CPU and async spawns churn exits, then a `ps` of this process's children to catch a zombie. Bun 1.4.2
// could miss a spawnSync child's exit and spin forever (test.leaks.ts); a hang blocks this thread, so the caller times it.
// Run as `bun test/spawnsync.load.check.ts`, or inside a compiled binary: `BUN_BE_BUN=1 <claude-manager> test/spawnsync.load.check.ts`.
// Prints one JSON line (LoadResult).

/** Busy children running while the calls are made. */
export const BUSY = 8;
/** Rounds of host calls; each makes SPAWNS_PER_ROUND spawnSync calls. */
export const ROUNDS = 150;
export const SPAWNS_PER_ROUND = 6;
/** A busy child stops on its own after this, or as soon as its parent is gone, so a killed check leaves nothing behind. */
const BUSY_MAX_MS = 120_000;
const CHURNERS = 2;

export interface LoadResult {
  bun: string;
  execPath: string;
  calls: number;
  ms: number;
  maxCallMs: number;
  /** Host calls whose answer was wrong for a live busy child. */
  wrong: string[];
  /** `pid stat command` of children of this process still listed after every busy child and churn spawn was awaited. */
  left: string[];
}

// BUN_BE_BUN makes a compiled claude-manager run `-e` as Bun; plain Bun ignores it.
const BUN_ENV = { ...process.env, BUN_BE_BUN: "1" };
const marker = `spawnsync-load-${crypto.randomUUID()}`;
const busyCode = `const p=process.ppid,e=Date.now()+${BUSY_MAX_MS};let i=0;while(Date.now()<e){if(++i%1e6===0&&process.ppid!==p)break}`;

async function churn(stop: { now: boolean }): Promise<void> {
  while (!stop.now) await Bun.spawn(["true"], { stdout: "ignore", stderr: "ignore" }).exited;
}

/** Runs every host spawnSync path once against `pid` (a live busy child) and returns the wrong answers. */
function round(pid: number, timed: (f: () => unknown) => unknown): string[] {
  const wrong: string[] = [];
  const startMs = timed(() => processStartMs(pid)) as number | null;
  if (startMs === null) wrong.push(`processStartMs(${pid}) = null`);
  const id = timed(() => childIdentity({ pid, startMs: startMs ?? 0 }, marker)); // two spawnSync calls
  if (id !== "same") wrong.push(`childIdentity(${pid}) = ${String(id)}`);
  if (!String(timed(() => processCommand(pid))).includes(marker)) wrong.push(`processCommand(${pid}) lacks the marker`);
  if (timed(() => isHostProcess(pid)) !== false) wrong.push(`isHostProcess(${pid}) = true`);
  if (!(timed(() => listProcesses()) as { pid: number }[]).some((p) => p.pid === pid)) wrong.push(`listProcesses misses ${pid}`);
  return wrong;
}

/** Children of this process that `ps` still lists (a zombie shows stat Z). */
async function leftChildren(): Promise<string[]> {
  const ps = Bun.spawn(["ps", "-axo", "pid=,ppid=,stat=,command="], { stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(ps.stdout).text(), ps.exited]);
  if (code !== 0) throw new Error(`ps for left children exited ${code}: ${await new Response(ps.stderr).text()}`);
  return out.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    return m && Number(m[2]) === process.pid && Number(m[1]) !== ps.pid ? [`${m[1]} ${m[3]} ${m[4]}`] : [];
  });
}

export async function runLoadCheck(): Promise<LoadResult> {
  const busy = Array.from({ length: BUSY }, () => Bun.spawn([process.execPath, "-e", busyCode, marker], { env: BUN_ENV, stdout: "ignore", stderr: "ignore" }));
  const stop = { now: false };
  const churners = Array.from({ length: CHURNERS }, () => churn(stop));
  const wrong: string[] = [];
  let maxCallMs = 0;
  const timed = (f: () => unknown) => {
    const t = performance.now();
    const v = f();
    maxCallMs = Math.max(maxCallMs, performance.now() - t);
    return v;
  };
  const t0 = performance.now();
  try {
    await Bun.sleep(100); // let the busy children reach their loop
    for (let i = 0; i < ROUNDS; i++) {
      wrong.push(...round(busy[i % BUSY]!.pid, timed));
      await Bun.sleep(0); // let the churners spawn and reap between rounds
    }
  } finally {
    stop.now = true;
    for (const b of busy) b.kill("SIGKILL");
    await Promise.all([...busy.map((b) => b.exited), ...churners]);
  }
  const ms = Math.round(performance.now() - t0);
  return { bun: process.versions.bun, execPath: process.execPath, calls: ROUNDS * SPAWNS_PER_ROUND, ms, maxCallMs: Math.round(maxCallMs), wrong, left: await leftChildren() };
}

if (import.meta.main) console.log(JSON.stringify(await runLoadCheck()));
