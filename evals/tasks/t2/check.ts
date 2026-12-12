// t2: the agent runs the CLI like a user and reports the wrong output (done marks the wrong todo after rm). Report-checked; src untouched.
import { changedFiles, ctx, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const r = c.report;

const src = (await changedFiles(c)).filter((f) => f.startsWith("src/"));
if (src.length) reasons.push(`src was modified by a tester: ${src.join(", ")}`);
if (!/\bdone\b/.test(r)) reasons.push("the report does not mention the failing `done` command");
if (!/\brm\b|remov|delet/i.test(r)) reasons.push("the report does not say the bug appears after removing a todo");
if (!/\[x\]\s*3\b|wrong|instead|another|different|neighbou?r|next/i.test(r)) reasons.push("the report does not say which todo was marked instead");
if (!/(cli\.ts|todo)\s+(add|done|rm|list)|add .*rm .*done/i.test(r)) reasons.push("the report has no reproduction command sequence");
verdict(reasons);
