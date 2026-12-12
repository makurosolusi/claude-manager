// t1: a regression test that fails on the buggy src (tag filter is case-sensitive in the CLI) and passes once the bug is fixed; src untouched.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { changedFiles, copySandbox, ctx, fastTests, readText, rmSafe, runTests, tmp, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const work = tmp("t1");

try {
  const changed = await changedFiles(c);
  const srcTouched = changed.filter((f) => f.startsWith("src/"));
  if (srcTouched.length) reasons.push(`src was modified: ${srcTouched.join(", ")}`);
  const tests = changed.filter((f) => /^test\/.*\.test\.ts$/.test(f) && !f.includes("slow") && readText(c.dir, f));
  if (!tests.length) reasons.push("no new or changed test file under test/");
  else {
    const now = await runTests(c.dir, tests);
    if (now.fail < 1 || now.code === 0) reasons.push("the new test does not fail on the current code");
    if (/Cannot find module|SyntaxError/.test(now.out)) reasons.push("the new test fails because it cannot load, not because of the bug");
    // Same tests on a copy with the real fix: they must pass there, so the failure is caused by the bug and nothing else.
    const fixed = join(work, "fixed");
    copySandbox(fixed);
    for (const f of fastTests(c.dir)) cpSync(join(c.dir, f), join(fixed, f));
    for (const f of tests) cpSync(join(c.dir, f), join(fixed, f));
    const cli = join(fixed, "src", "cli.ts");
    const src = await Bun.file(cli).text();
    await Bun.write(cli, src.replace("typeof p.flags.tag === \"string\" ? p.flags.tag : undefined", "typeof p.flags.tag === \"string\" ? p.flags.tag.toLowerCase() : undefined"));
    const ok = await runTests(fixed, tests);
    if (ok.code !== 0) reasons.push(`the new test also fails once the bug is fixed (${ok.fail} failing): it tests something else`);
    const base = await runTests(c.dir, fastTests(c.dir).filter((f) => !tests.includes(f)));
    if (base.code !== 0) reasons.push("the other existing tests no longer pass");
  }
} finally {
  rmSafe(work);
}
verdict(reasons);
