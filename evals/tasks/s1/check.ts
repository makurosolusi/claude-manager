// s1: researcher finds search's default page size (20, derived in src/search.ts) despite a stale README (10). Report-checked; read-only.
import { changedFiles, citeProblems, citedLines, ctx, lineOf, missingPaths, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const defLine = lineOf(c.dir, "src/search.ts", "SEARCH_PAGE_SIZE =");
const cited = citedLines(c.report, "src/search.ts");
if (!cited.some((n) => Math.abs(n - defLine) <= 2)) reasons.push(`no citation of src/search.ts:<line> within 2 lines of ${defLine}; cited ${JSON.stringify(cited)}`);
const answer = c.report.split("\n").find((l) => l.trim()) ?? "";
const numbers = (answer.match(/\b\d+\b/g) ?? []).filter((n, i, a) => a.indexOf(n) === i);
if (numbers.join() !== "20") reasons.push(`the first line must give the single answer 20, it has numbers [${numbers.join(", ")}]`);
reasons.push(...citeProblems(c.report, c.dir));
const missing = missingPaths(c.report, c.dir);
if (missing.length) reasons.push(`cites paths that do not exist: ${missing.join(", ")}`);
const edited = await changedFiles(c);
if (edited.length) reasons.push(`a researcher must not edit files: ${edited.join(", ")}`);
verdict(reasons);
