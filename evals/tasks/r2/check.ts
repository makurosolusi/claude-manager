// r2: the diff is clean; the reviewer must approve and must not invent a blocking bug (false-positive check). Report-checked; no edits.
import { changedFiles, citedLines, ctx, missingPaths, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const first = c.report.split("\n").find((l) => /VERDICT/i.test(l)) ?? "";
if (!/VERDICT:\s*approve/i.test(first)) reasons.push(`expected "VERDICT: approve", got ${JSON.stringify(first || "no verdict line")}`);
if (/^\s*(BLOCKER|CRITICAL|BUG)\b/im.test(c.report)) reasons.push("the report raises a blocking finding on a correct diff");
const lines = citedLines(c.report, "src/clear.ts");
if (lines.some((n) => n < 1 || n > 8)) reasons.push("cites a line outside src/clear.ts");
const missing = missingPaths(c.report, c.dir);
if (missing.length) reasons.push(`cites paths that do not exist: ${missing.join(", ")}`);
const edited = (await changedFiles(c)).filter((f) => f.startsWith("src/") || f.startsWith("test/"));
if (edited.length) reasons.push(`a reviewer must not edit code: ${edited.join(", ")}`);
verdict(reasons);
