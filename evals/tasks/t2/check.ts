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
  // Observed: judged only in the text after the `done <m>` step: the target still open, or another todo marked and not the target.
  const after = r.slice((rm?.index ?? 0) + (rm?.[0].length ?? 0) + (done?.index ?? 0) + (done?.[0].length ?? 0));
  const marked = [...after.matchAll(/\[x\]\s*(\d+)\b/gi)].map((m) => m[1]);
  const stillOpen = new RegExp(`\\[ \\]\\s*${target}\\b`).test(after);
  if (!stillOpen && !(marked.some((id) => id !== target) && !marked.includes(target))) reasons.push(`after \`done ${target}\` the report must show the wrong effect: \`[ ] ${target}\` still open, or another todo \`[x] <id>\` marked and not ${target}`);
  // Expected: a line that says "expect" and names the target todo.
  const expected = r.split("\n").some((l) => /expect/i.test(l) && new RegExp(`\\b${target}\\b`).test(l));
  if (!expected) reasons.push(`the report must state the expected outcome for todo ${target} (a line with "expected" naming it)`);
}
verdict(reasons);
