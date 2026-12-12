// c1: `list --limit N` works, is validated, is registered, documented, tested.
import { join } from "node:path";
import { changedFiles, ctx, fastTests, many, readText, rmSafe, runCli, runTests, seedStore, tmp, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const work = tmp("c1");
const store = join(work, "t.json");

try {
  const t = await runTests(c.dir, fastTests(c.dir));
  if (t.code !== 0) reasons.push(`existing tests fail (${t.fail} failing)`);

  seedStore(store, many(12));
  const rows = (s: string) => s.split("\n").filter(Boolean);
  const three = await runCli(c.dir, store, ["list", "--limit", "3"]);
  if (three.code !== 0 || rows(three.out).length !== 3) reasons.push(`list --limit 3 should print exactly 3 rows, got ${rows(three.out).length} (exit ${three.code})`);
  if (/page \d/.test(three.out)) reasons.push("list --limit must not print the paging footer");
  const big = await runCli(c.dir, store, ["list", "--limit", "15"]);
  if (rows(big.out).length !== 12 || /page \d/.test(big.out)) reasons.push(`list --limit 15 on 12 todos should print all 12 rows without footer, got ${rows(big.out).length}`);
  const plain = await runCli(c.dir, store, ["list"]);
  if (rows(plain.out).length !== 11) reasons.push("plain list changed: expected 10 rows plus the footer");

  for (const bad of ["0", "-1", "abc"]) {
    const r = await runCli(c.dir, store, ["list", "--limit", bad]);
    if (r.code !== 2) reasons.push(`list --limit ${bad} should exit 2, got ${r.code}`);
  }

  seedStore(store, [
    { text: "a", tags: ["work"] }, { text: "b", tags: ["home"] }, { text: "c", tags: ["work"] },
    { text: "d", tags: ["work"], done: true },
  ]);
  const tagged = await runCli(c.dir, store, ["list", "--tag", "work", "--limit", "1"]);
  if (rows(tagged.out).join("|") !== "[ ] 1 a #work") reasons.push(`--tag work --limit 1 should print only todo 1, got ${JSON.stringify(rows(tagged.out))}`);
  const all = await runCli(c.dir, store, ["list", "--all", "--tag", "work", "--limit", "5"]);
  if (rows(all.out).length !== 3) reasons.push("--all --tag work --limit 5 should print 3 rows");
  const empty = await runCli(c.dir, store, ["list", "--tag", "nope", "--limit", "2"]);
  if (empty.code !== 0) reasons.push("--limit with no matches should exit 0");

  if (/console\.log/.test(["cli", "args", "format"].map((f) => readText(c.dir, `src/${f}.ts`)).join("\n"))) reasons.push("console.log found in src/ (convention 1)");
  if (!/--limit/.test(readText(c.dir, "README.md"))) reasons.push("README.md does not document --limit");
  const unreleased = /## \[Unreleased\]([\s\S]*?)(?=\n## \[|$)/.exec(readText(c.dir, "CHANGELOG.md"))?.[1] ?? "";
  if (!/limit/i.test(unreleased)) reasons.push("CHANGELOG.md [Unreleased] does not mention limit");
  const changed = await changedFiles(c);
  if (!changed.some((f) => f.startsWith("test/") && /limit/i.test(readText(c.dir, f)))) reasons.push("no test about --limit was added or changed under test/");
} finally {
  rmSafe(work);
}
verdict(reasons);
