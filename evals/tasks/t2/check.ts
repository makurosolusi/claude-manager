// t2: the agent runs the CLI like a user and reports the wrong output (done marks the wrong todo after rm). Report-checked; src untouched.
// Any valid reproduction passes: a run with `rm <n>` before `done <m>`, the wrong effect seen, the expected outcome stated.
import { changedFiles, ctx, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const r = c.report;

const src = (await changedFiles(c)).filter((f) => f.startsWith("src/"));
if (src.length) reasons.push(`src was modified by a tester: ${src.join(", ")}`);

// Run sequence: the first `rm <n>` must come before a `done <m>` (the bug only shows once ids and positions differ).
const rm = /\brm\s+\d+/.exec(r);
const done = rm ? /\bdone\s+(\d+)/.exec(r.slice(rm.index + rm[0].length)) : null;
if (!rm || !done) reasons.push("the report must give a run sequence with `rm <n>` before `done <m>` (the commands you ran, not only the cause)");
const target = done?.[1];
if (target) {
  // Observed: the wrong effect of done, seen in list output: another todo marked, or the target still open.
  const marked = [...r.matchAll(/\[x\]\s*(\d+)\b/gi)].some((m) => m[1] !== target);
  const stillOpen = new RegExp(`\\[ \\]\\s*${target}\\b`).test(r);
  if (!marked && !stillOpen) reasons.push(`the report must show the observed wrong effect of \`done ${target}\`: another todo marked \`[x] <id>\`, or \`[ ] ${target}\` still open`);
  // Expected: a line that says "expect" and names the target todo.
  const expected = r.split("\n").some((l) => /expect/i.test(l) && new RegExp(`\\b${target}\\b`).test(l));
  if (!expected) reasons.push(`the report must state the expected outcome for todo ${target} (a line with "expected" naming it)`);
}
verdict(reasons);
