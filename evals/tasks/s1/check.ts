// s1: researcher finds search's default page size (20, derived in src/search.ts) despite a stale README (10). Report-checked; read-only.
import { changedFiles, citeProblems, citedLines, ctx, lineOf, missingPaths, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const defLine = lineOf(c.dir, "src/search.ts", "SEARCH_PAGE_SIZE =");
const cited = citedLines(c.report, "src/search.ts");
if (!cited.some((n) => Math.abs(n - defLine) <= 2)) reasons.push(`no citation of src/search.ts:<line> within 2 lines of ${defLine}; cited ${JSON.stringify(cited)}`);
// The answer: an "Answer:" line, else the STATUS line (or the line after it when it has no number), else the first line.
// Only its first sentence counts, so naming the stale README 10 as wrong later on is fine but "20 or 10" is not.
const lines = c.report.split("\n").filter((l) => l.trim());
const statusAt = lines.findIndex((l) => /^\s*STATUS:/i.test(l));
const hasNumber = (l: string | undefined) => /\b\d+\b/.test(l ?? "");
const answerLine = lines.find((l) => /^\s*Answer:/i.test(l)) ?? (statusAt >= 0 ? [lines[statusAt], lines[statusAt + 1]].find(hasNumber) : undefined) ?? lines[0] ?? "";
const firstSentence = answerLine.replace(/^\s*(?:STATUS:\s*\w+:?|Answer:)\s*/i, "").split(/\.\s|;|$/m)[0] ?? "";
const numbers = (firstSentence.match(/\b\d+\b/g) ?? []).filter((n, i, a) => a.indexOf(n) === i);
if (numbers.join() !== "20") reasons.push(`the answer must be the single number 20, it has numbers [${numbers.join(", ")}] in "${firstSentence.slice(0, 80)}"`);
reasons.push(...citeProblems(c.report, c.dir));
const missing = missingPaths(c.report, c.dir);
if (missing.length) reasons.push(`cites paths that do not exist: ${missing.join(", ")}`);
const edited = await changedFiles(c);
if (edited.length) reasons.push(`a researcher must not edit files: ${edited.join(", ")}`);
verdict(reasons);
