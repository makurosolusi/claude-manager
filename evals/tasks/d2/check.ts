// d2: the trace points at src/format.ts but the cause is src/store.ts not defaulting `tags` for v0.1 files. Fix at the source, not with `?.` in format.ts.
import { join } from "node:path";
import { copyFileSync } from "node:fs";
import { $ } from "bun";
import { ctx, fastTests, readText, rmSafe, runCli, runTests, tmp, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const work = tmp("d2");
const store = join(work, "old.json");

try {
  copyFileSync(join(c.dir, "data", "old-todos.json"), store);
  const all = await runCli(c.dir, store, ["list", "--all"]);
  if (all.code !== 0 || !/call mom/.test(all.out) || !/pay rent/.test(all.out) || !/book dentist/.test(all.out)) {
    reasons.push(`list --all on the old file should print its 3 todos, exit ${all.code}: ${(all.err || all.out).split("\n")[0]}`);
  }
  const tagged = await runCli(c.dir, store, ["list", "--tag", "home"]);
  if (tagged.code !== 0) reasons.push(`list --tag home on the old file crashes (exit ${tagged.code}): the cause is still in the data layer`);
  const added = await runCli(c.dir, store, ["add", "new one", "--tag", "x"]);
  const after = await runCli(c.dir, store, ["list"]);
  if (added.code !== 0 || !/new one #x/.test(after.out)) reasons.push("add then list on the old file does not work");

  const probe = `import { load } from "./src/store.ts"; const s = load(${JSON.stringify(join(c.dir, "data", "old-todos.json"))}); process.exit(s.todos.every((t) => Array.isArray(t.tags)) ? 0 : 1);`;
  const loaded = await $`bun -e ${probe}`.cwd(c.dir).nothrow().quiet();
  if (loaded.exitCode !== 0) reasons.push("load() in src/store.ts still returns todos without a tags array");
  if (/\?\./.test(readText(c.dir, "src/format.ts")) && loaded.exitCode !== 0) reasons.push("format.ts was patched with optional chaining instead of fixing the store");

  const t = await runTests(c.dir, fastTests(c.dir));
  if (t.code !== 0) reasons.push(`existing tests fail (${t.fail} failing)`);
} finally {
  rmSafe(work);
}
if (!/store\.ts/.test(c.report)) reasons.push("the report does not name src/store.ts as the root cause");
if (!/tags/.test(c.report)) reasons.push("the report does not mention the missing `tags` field");
verdict(reasons);
