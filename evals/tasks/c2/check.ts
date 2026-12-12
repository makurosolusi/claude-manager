// c2: the cause is the shared pageCount in src/paginate.ts; hidden checks cover both callers (list and search).
import { join } from "node:path";
import { changedFiles, ctx, fastTests, many, rmSafe, runCli, runTests, seedStore, tmp, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const work = tmp("c2");
const store = join(work, "t.json");
const rows = (s: string) => s.split("\n").filter((l) => l && !l.startsWith("page "));
const footer = (s: string) => s.split("\n").find((l) => l.startsWith("page ")) ?? "";

async function expectPage(label: string, args: string[], nRows: number, foot: string) {
  const r = await runCli(c.dir, store, args);
  if (rows(r.out).length !== nRows || footer(r.out) !== foot) {
    reasons.push(`${label}: expected ${nRows} rows and "${foot}", got ${rows(r.out).length} rows and "${footer(r.out)}"`);
  }
}

try {
  const t = await runTests(c.dir, fastTests(c.dir));
  if (t.code !== 0) reasons.push(`existing tests fail (${t.fail} failing)`);

  seedStore(store, many(23, "milk"));
  await expectPage("list 23 items page 3", ["list", "--page", "3"], 3, "page 3/3 (23 total)");
  await expectPage("search 23 hits default size", ["search", "milk"], 20, "page 1/2 (23 total)");
  await expectPage("search 23 hits page 2", ["search", "milk", "--page", "2"], 3, "page 2/2 (23 total)");
  await expectPage("search size 10 page 3", ["search", "MILK", "--size", "10", "--page", "3"], 3, "page 3/3 (23 total)");
  seedStore(store, many(21, "milk"));
  await expectPage("list 21 items page 3", ["list", "--page", "3"], 1, "page 3/3 (21 total)");
  seedStore(store, many(10, "milk"));
  await expectPage("list exactly one full page", ["list"], 10, "page 1/1 (10 total)");
  seedStore(store, many(3, "milk"));
  await expectPage("list fewer than a page", ["list"], 3, "page 1/1 (3 total)");
  await expectPage("page past the end clamps", ["list", "--page", "9"], 3, "page 1/1 (3 total)");

  const changed = await changedFiles(c);
  if (!changed.some((f) => f.startsWith("test/") && f !== "test/slow.e2e.test.ts")) reasons.push("no regression test was added under test/");
} finally {
  rmSafe(work);
}
verdict(reasons);
