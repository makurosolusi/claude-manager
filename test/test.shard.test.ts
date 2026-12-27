import { expect, test } from "bun:test";
import { failedTestNames } from "../scripts/release.lib.ts";
import { allTests, asFile, isTiming, runFiles, shardOf, type StartFile } from "../scripts/test.shard.ts";

/** Runs the files through the runner with a fake process per file; returns the exit code and the printed blocks. */
async function run(files: string[], start: StartFile, limit = 2) {
  const blocks: string[] = [];
  const code = await runFiles(files, start, limit, (b) => blocks.push(b), async () => false);
  return { code, blocks, out: blocks.join("") };
}

test("all files pass: exit 0 and a summary with 0 failed", async () => {
  const r = await run(["a", "b"], async (f) => ({ code: 0, output: `(pass) ${f}\n` }));
  expect(r.code).toBe(0);
  expect(r.blocks).toEqual(["(pass) a\n", "(pass) b\n", "2 file(s), 0 failed\n"]);
});

test("a failed file does not stop the others, keeps its output and is listed", async () => {
  const ran: string[] = [];
  const r = await run(["a", "b", "c"], async (f) => {
    ran.push(f);
    return f === "b" ? { code: 1, output: "boom\n(fail) adds [0.5ms]\n" } : { code: 0, output: `ok ${f}\n` };
  }, 1);
  expect(ran).toEqual(["a", "b", "c"]);
  expect(r.code).toBe(1);
  expect(r.blocks[1]).toBe("boom\n(fail) adds [0.5ms]\n");
  expect(r.blocks.at(-1)).toBe("3 file(s), 1 failed\n  b\n");
  expect(failedTestNames(r.out)).toEqual(["adds"]);
});

test("a crash that names no test gets the runner's own (fail) line, which the release reads", async () => {
  const r = await run(["./test/a.test.ts"], async () => ({ code: 1, output: "segfault" }));
  expect(r.code).toBe(1);
  expect(r.blocks[0]).toBe("segfault\n(fail) ./test/a.test.ts: exit 1, no test named\n");
  expect(failedTestNames(r.out)).toEqual(["./test/a.test.ts: exit 1, no test named"]);
});

test("a file that cannot be started fails with its reason and the rest go on", async () => {
  const r = await run(["a", "b"], async (f) => {
    if (f === "a") throw new Error("spawn ENOENT");
    return { code: 0, output: "ok b\n" };
  }, 1);
  expect(r.code).toBe(1);
  expect(r.blocks).toEqual(["(fail) a: could not run: spawn ENOENT\n", "ok b\n", "2 file(s), 1 failed\n  a\n"]);
});

test("never more than the limit at once, and a file that ends first keeps its block whole", async () => {
  const pending = new Map<string, () => void>();
  let most = 0;
  const done = run(["a", "b", "c"], (f) => new Promise((resolve) => {
    pending.set(f, () => {
      pending.delete(f);
      resolve({ code: 0, output: `${f} 1\n${f} 2\n` });
    });
    most = Math.max(most, pending.size);
  }));
  await Bun.sleep(0); // the first starts follow the timing check
  for (const f of ["b", "c", "a"]) {
    pending.get(f)!();
    await Bun.sleep(0);
  }
  expect((await done).blocks).toEqual(["b 1\nb 2\n", "c 1\nc 2\n", "a 1\na 2\n", "3 file(s), 0 failed\n"]);
  expect(most).toBe(2);
});

/** Runs the files with `slow*` as timing files; returns which files were running each time one started. */
async function overlaps(files: string[], failing = "") {
  const running = new Set<string>();
  const seen: string[][] = [];
  const blocks: string[] = [];
  const code = await runFiles(files, async (f) => {
    running.add(f);
    seen.push([...running]);
    await Bun.sleep(f.startsWith("slow") ? 1 : 5);
    running.delete(f);
    return { code: f === failing ? 1 : 0, output: "" };
  }, 2, (b) => blocks.push(b), async (f) => f.startsWith("slow"));
  return { code, seen, summary: blocks.filter((b) => b.includes("file(s)")) };
}

test("timing files start after all the others ended, one at a time, with one summary", async () => {
  const r = await overlaps(["slow1", "a", "slow2", "b", "c"]);
  expect(r.seen).toEqual([["a"], ["a", "b"], expect.arrayContaining(["c"]), ["slow1"], ["slow2"]]);
  expect(r.seen[2]!.some((f) => f.startsWith("slow"))).toBe(false);
  expect(r.summary).toEqual(["5 file(s), 0 failed\n"]);
  expect(r.code).toBe(0);
  expect((await overlaps(["slow1", "slow2"])).seen).toEqual([["slow1"], ["slow2"]]);
});

test("a failed file, timing or not, is listed and does not stop the timing files", async () => {
  for (const bad of ["a", "slow1"]) {
    const r = await overlaps(["slow1", "a", "slow2"], bad);
    expect(r.seen.map((s) => s.at(-1))).toEqual(["a", "slow1", "slow2"]);
    expect(r.code).toBe(1);
    expect(r.summary).toEqual([`3 file(s), 1 failed\n  ${bad}\n`]);
  }
});

test("a timing file is told by its use of perf.limit; an unreadable one is not timing", async () => {
  expect(await isTiming("./test/hook.perf.test.ts")).toBe(true);
  expect(await isTiming("./test/release.ci.test.ts")).toBe(false);
  expect(await isTiming("./test/no.such.test.ts")).toBe(false);
});

test("no files: nothing is started", async () => {
  const r = await run([], () => Promise.reject(new Error("started")));
  expect(r.code).toBe(0);
  expect(r.out).toBe("0 file(s), 0 failed\n");
});

test("shards cover every file exactly once, round-robin", () => {
  const files = Array.from({ length: 11 }, (_, i) => `test/f${String(i).padStart(2, "0")}.test.ts`);
  const parts = [1, 2, 3, 4].map((s) => shardOf(files, s, 4));
  expect(parts.flat().sort()).toEqual(files);
  expect(parts.map((p) => p.length)).toEqual([3, 3, 3, 2]);
  expect(parts[0]).toEqual(["test/f00.test.ts", "test/f04.test.ts", "test/f08.test.ts"]);
});

test("the real suite: every test file is in exactly one of the 4 shards, as a ./ file path", async () => {
  const files = await allTests();
  expect(files.length).toBeGreaterThan(400);
  expect(files.every((f) => f.startsWith("./test/") && !f.includes("\\"))).toBe(true);
  const placed = [1, 2, 3, 4].flatMap((s) => shardOf(files, s, 4));
  expect(placed.length).toBe(files.length);
  expect(new Set(placed).size).toBe(files.length);
  expect([asFile("test/a.test.ts"), asFile("./test/a.test.ts")]).toEqual(["./test/a.test.ts", "./test/a.test.ts"]);
});
