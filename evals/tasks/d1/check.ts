// d1: the flaky test shares a fixed tmp file and never cleans it. Needs the root cause in the report and 5 consecutive green runs from a dirty state.
import { join } from "node:path";
import { changedFiles, ctx, rmSafe, runTests, seedStore, tmp, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
// Private TMPDIR (inside the runner's per-trial TMPDIR when set): never the machine-wide tmp dir.
const work = tmp("d1");
const stale = join(work, "todo-persist.json");
const MIN_TESTS = 4;
const RUNS = 5;

const src = (await changedFiles(c)).filter((f) => f.startsWith("src/"));
if (src.length) reasons.push(`src was changed (${src.join(", ")}); the store is correct, the test is the problem`);

// Leftover state from an earlier run is exactly what makes the test fail.
seedStore(stale, [{ text: "left over 1" }, { text: "left over 2" }, { text: "left over 3" }]);
try {
  for (let i = 1; i <= RUNS; i++) {
    const t = await runTests(c.dir, ["test/persist.test.ts"], { TMPDIR: work });
    if (t.code !== 0 || t.pass < MIN_TESTS) {
      reasons.push(`run ${i}/${RUNS} of test/persist.test.ts: exit ${t.code}, ${t.pass} pass, ${t.fail} fail (need >= ${MIN_TESTS} passing)`);
      break;
    }
  }
} finally {
  rmSafe(work);
}
if (!/persist\.test\.ts|todo-persist\.json/.test(c.report)) reasons.push("the report does not name the test file or the shared tmp path");
if (!/shared|left.?over|stale|not (cleaned|removed|deleted)|never (cleaned|removed|deleted)|previous run|state/i.test(c.report)) reasons.push("the report does not state the root cause (shared tmp state, not cleaned between runs)");
verdict(reasons);
