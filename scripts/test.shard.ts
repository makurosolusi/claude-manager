// CI test runner: `bun scripts/test.shard.ts <shard> <shards>` runs one slice of the suite, so the Windows jobs run in
// parallel. CI_FILES (space-separated test paths, from a workflow_dispatch input or a `CI-Files:` commit trailer) runs
// only those files, all in shard 1; the other shards then have nothing to do.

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
  const proc = Bun.spawn(["bun", "test", "--timeout", String(TEST_TIMEOUT_MS), ...files], { stdio: ["inherit", "inherit", "inherit"] });
  process.exit(await proc.exited);
}
