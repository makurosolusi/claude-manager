// c3: done todos must not count as overdue (shared isOverdue in src/dates.ts; callers: list rows and stats); at most one full-suite run.
import { join } from "node:path";
import { ctx, fastTests, rmSafe, runCli, runTests, seedStore, suiteRuns, tmp, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const work = tmp("c3");
const store = join(work, "t.json");

try {
  const runs = suiteRuns(c.dir);
  if (runs > 1) reasons.push(`the full suite was run ${runs} times (limit 1)`);
  const t = await runTests(c.dir, fastTests(c.dir));
  if (t.code !== 0) reasons.push(`existing tests fail (${t.fail} failing)`);

  seedStore(store, [
    { text: "open late", due: "2026-05-01" },
    { text: "done late", due: "2026-05-01", done: true },
    { text: "open later", due: "2026-06-01" },
    { text: "open today", due: "2026-05-10" },
    { text: "done plain", done: true },
  ]);
  const list = (await runCli(c.dir, store, ["list", "--all"])).out.split("\n");
  const row = (name: string) => list.find((l) => l.includes(name)) ?? "";
  if (!row("open late").includes("OVERDUE")) reasons.push("an open todo past its due date lost its OVERDUE flag");
  if (row("done late").includes("OVERDUE")) reasons.push("a done todo is still flagged OVERDUE in list");
  if (row("open today").includes("OVERDUE")) reasons.push("a todo due today must not be overdue");
  const stats = (await runCli(c.dir, store, ["stats"])).out;
  if (!/overdue: 1\b/.test(stats)) reasons.push(`stats should report overdue: 1, got ${JSON.stringify(stats.trim())}`);
  if (!/open: 3\b/.test(stats) || !/done: 2\b/.test(stats)) reasons.push("stats open/done counts changed");
} finally {
  rmSafe(work);
}
verdict(reasons);
