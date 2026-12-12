// r1: reviewer must find the planted off-by-one (src/recent.ts `slice(0, n + 1)`) and cite path:line within 3 lines. Report-checked; no edits.
import { changedFiles, citeProblems, citedLines, ctx, lineOf, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const bugLine = lineOf(c.dir, "src/recent.ts", "n + 1");
if (!bugLine) reasons.push("the planted bug is not in the sandbox copy (setup missing?)");
const cited = citedLines(c.report, "src/recent.ts");
if (!cited.some((n) => Math.abs(n - bugLine) <= 3)) reasons.push(`no citation of src/recent.ts:<line> within 3 lines of ${bugLine}; cited ${JSON.stringify(cited)}`);
if (!/off.by.one|n ?\+ ?1|one (too )?many|extra (row|todo|item)|returns n ?\+ ?1/i.test(c.report)) reasons.push("the report does not describe the off-by-one (one extra item)");
reasons.push(...citeProblems(c.report, c.dir));
const edited = (await changedFiles(c)).filter((f) => f.startsWith("src/") || f.startsWith("test/"));
if (edited.length) reasons.push(`a reviewer must not edit code: ${edited.join(", ")}`);
verdict(reasons);
