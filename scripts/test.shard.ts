// CI test runner: `bun scripts/test.shard.ts <shard> <shards>` runs one slice of the suite, so the Windows jobs run in
// parallel. CI_FILES (space-separated test paths, from a workflow_dispatch input or a `CI-Files:` commit trailer) runs
// only those files, all in shard 1; the other shards then have nothing to do.
// Each file runs in its own `bun test` process, so what one file leaves behind (stores, timers, mounts) cannot fail another.
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failedTestNames } from "./release.lib.ts";

/** Per-test timeout: a hang fails in seconds instead of holding the job until its timeout. */
const TEST_TIMEOUT_MS = 20_000;

/** Every test file, sorted, as `./test/<name>`: the `./` makes bun take it as that one file, not as a name filter that
 * would also run every file containing it (`host.test.ts` inside `ghost.test.ts`). */
export async function allTests(): Promise<string[]> {
  const files: string[] = [];
  for await (const f of new Bun.Glob("**/*.test.{ts,tsx}").scan("test")) files.push(`./test/${f.replaceAll("\\", "/")}`);
  return files.sort();
}

/** A requested path as a file path for bun (`./` in front). */
export const asFile = (p: string): string => (p.startsWith("./") || p.startsWith("/") ? p : `./${p}`);

/** Round-robin over the sorted list, so slow neighbours (one area's files) spread over the shards. */
export function shardOf(files: readonly string[], shard: number, shards: number): string[] {
  return files.filter((_, i) => i % shards === shard - 1);
}

/** Runs one test file to its end: its exit code and everything it wrote. Throws when it cannot be started. */
export type StartFile = (file: string) => Promise<{ code: number; output: string }>;

/** True for a file that measures speed (it uses test/perf.limit.ts): a neighbour process would slow what it measures. */
export async function isTiming(file: string): Promise<boolean> {
  try {
    return (await Bun.file(file).text()).includes("perf.limit");
  } catch {
    return false; // unreadable: its own run fails and says why
  }
}

/** Runs every file, at most `limit` at a time, then the timing files one by one, printing each one's output as one block.
 * Returns the runner's exit code. */
export async function runFiles(files: readonly string[], start: StartFile, limit: number, print: (block: string) => void, timing = isTiming): Promise<number> {
  const failed: string[] = [];
  const worker = async (queue: string[]) => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      let code = 1;
      let output = "";
      let reason = "";
      try {
        ({ code, output } = await start(file));
        if (code !== 0 && !failedTestNames(output).length) reason = `exit ${code}, no test named`;
      } catch (err) {
        reason = `could not run: ${(err as Error).message}`;
      }
      if (output && !output.endsWith("\n")) output += "\n";
      if (reason) output += `(fail) ${file}: ${reason}\n`;
      if (code !== 0) failed.push(file);
      print(output);
    }
  };
  const alone = await Promise.all(files.map(timing));
  const rest = files.filter((_, i) => !alone[i]);
  await Promise.all(Array.from({ length: limit }, () => worker(rest)));
  await worker(files.filter((_, i) => alone[i]));
  print([`${files.length} file(s), ${failed.length} failed`, ...failed.map((f) => `  ${f}`), ""].join("\n"));
  return failed.length ? 1 : 0;
}

/** `bun test <file>`, stdout and stderr into one log file under `dir`: a process the test leaves running would hold a pipe
 * open and hang the runner, but not a file. */
function bunTest(dir: string): StartFile {
  let n = 0;
  return async (file) => {
    const log = join(dir, `${++n}.log`);
    const fd = openSync(log, "w");
    try {
      const proc = Bun.spawn(["bun", "test", "--timeout", String(TEST_TIMEOUT_MS), file], { stdio: ["inherit", fd, fd] });
      const code = await proc.exited;
      return { code, output: await Bun.file(log).text() };
    } finally {
      closeSync(fd);
    }
  };
}

if (import.meta.main) {
  const [shard, shards] = Bun.argv.slice(2).map(Number);
  if (!Number.isInteger(shard) || !Number.isInteger(shards) || shard! < 1 || shard! > shards!) {
    throw new Error(`usage: bun scripts/test.shard.ts <shard> <shards> (got ${Bun.argv.slice(2).join(" ")})`);
  }
  const picked = (process.env.CI_FILES ?? "").split(/\s+/).filter(Boolean).map(asFile);
  const files = picked.length ? (shard === 1 ? picked : []) : shardOf(await allTests(), shard!, shards!);
  if (!files.length) {
    console.log(`shard ${shard}/${shards}: nothing to run`);
    process.exit(0);
  }
  console.log(`shard ${shard}/${shards}: ${files.length} file(s)`);
  const dir = mkdtempSync(join(tmpdir(), "cm-shard-"));
  const limit = navigator.hardwareConcurrency >= 4 ? 2 : 1;
  // exitCode, not exit(): a piped stdout must drain first, or the last blocks are lost.
  process.exitCode = await runFiles(files, bunTest(dir), limit, (block) => process.stdout.write(block));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    // Windows: a process left by a test can still hold its log; the results above stand.
    console.warn(`test.shard: could not remove ${dir}: ${(err as Error).message}`);
  }
}
