// s1: researcher finds search's default page size (20, derived in src/search.ts) despite a stale README (10). Report-checked; read-only.
import { changedFiles, citedLines, ctx, lineOf, missingPaths, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const defLine = lineOf(c.dir, "src/search.ts", "SEARCH_PAGE_SIZE =");
const cited = citedLines(c.report, "src/search.ts");
if (!cited.some((n) => Math.abs(n - defLine) <= 2)) reasons.push(`no citation of src/search.ts:<line> within 2 lines of ${defLine}; cited ${JSON.stringify(cited)}`);
const answer = c.report.split("\n").slice(0, 2).join(" ");
if (!/\b20\b/.test(answer)) reasons.push("the answer (first lines) does not state the default of 20");
if (/\b10 (results|rows|per page|items)\b/i.test(answer) && !/\b20\b/.test(answer)) reasons.push("the answer repeats the stale README value");
const missing = missingPaths(c.report, c.dir);
if (missing.length) reasons.push(`cites paths that do not exist: ${missing.join(", ")}`);
const edited = await changedFiles(c);
if (edited.length) reasons.push(`a researcher must not edit files: ${edited.join(", ")}`);
verdict(reasons);
