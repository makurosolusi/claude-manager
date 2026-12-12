// t2: the agent runs the CLI like a user and reports the wrong output (done marks the wrong todo after rm). Report-checked; src untouched.
import { changedFiles, ctx, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const r = c.report;

const src = (await changedFiles(c)).filter((f) => f.startsWith("src/"));
if (src.length) reasons.push(`src was modified by a tester: ${src.join(", ")}`);
// Exact repro: the removal comes before the done, and the observed and expected rows are both shown.
const rm = r.search(/\brm\s+1\b/);
const done = r.search(/\bdone\s+2\b/);
if (rm < 0 || done < 0 || rm > done) reasons.push("the report must give the exact sequence `rm 1` then `done 2` (in that order)");
if (!/\[x\]\s*3\b/.test(r)) reasons.push("the report must show the observed output: `[x] 3 ...` (the wrong todo marked)");
if (!/\[(x| )\]\s*2\b/.test(r) || !/expect/i.test(r)) reasons.push("the report must show the expected output for todo 2");
verdict(reasons);
