import { DIVISION_MANAGER_SUFFIX } from "../config/config.divisions.ts";
import { careOf, type Care } from "../config/model.care.ts";
import { CENTRAL_AGENT, MANAGER_AGENT } from "../managers/manager.kind.ts";
import { ROSTER_PLACEHOLDER, type Role } from "./roles.presets.ts";
import { canEdit, canRun, roleModel } from "./roles.render.ts";

const editText = (care: Care, runs: boolean): string => `## Check yourself
${care === "steps" ? "Do the brief's steps in its order, one at a time, and check each before the next.\n" : ""}Before your first change, write down:
${runs ? "- Start: `git status` and `git log -1` show the branch or commit the brief names. If not, and the brief doesn't say how to get there, stop and report.\n" : ""}- Results: every outcome the brief asks for, numbered, each with what you expect to see. Add the odd cases: empty, missing, invalid, very long, done twice.
- Same elsewhere: search for every other place with the same pattern, text or fault and list it with \`path:line\`. Change those in your files, report the rest.
${care === "steps"
  ? "- Open choices: choose nothing yourself. A step that doesn't fit what you find, or leaves a choice, means stop and report it."
  : "- Open choices: where the brief can be read in two ways. Small and easy to undo: take the simplest and name it in the report. Otherwise stop and report the options."}

Work until every result on the list is done; the hard one is not a reason to stop after the easy ones.
Before you report, go through the list again:
- Try each result, compare it with what you expected, and mark it done or not done. One not done makes the report PARTIAL.
- Tests, messages and translations that state the behaviour you changed belong to it: update those in files you may change, name the others in the report.
- Something on screen changed: open real pictures, narrow and wide, in the theme the brief names, with long text and missing pictures. Not opened: write "not seen on screen".
<example>
Brief: "Show the year on a card's date only when it isn't this year."
Results: 1. this year → "27 Dec". 2. last year → "27 Dec 2025". 3. no date → nothing. 4. broken date → nothing, no error.
Same elsewhere: src/list.tsx:88 formats it alike → changed too. src/mail.ts:12 → not my file, reported.
</example>`;

const readText = (care: Care): string => `## Check yourself
- Before you read, write down each question or check of the brief, numbered.
- Answer under the same numbers and leave none out; "not found", with where you looked, is an answer.
- Open the source and read the exact line. A search hit, a file name or your memory is not evidence.
- One hit: search once more before you call it the only one.
- Before you report, count: as many answers as questions, each with its \`path:line\` or URL.
${care === "steps" ? "- Answer only what is asked: no advice, no design; a follow-up fits in the report's Next line.\n" : ""}<example>
Questions: 1. Where is the timeout set? 2. Who can change it?
1. 60 s, src/http.ts:12. 2. Not found: searched "timeout" in src/config and docs.
</example>`;

/** Managers lead rather than work: `manager`, Central, and a division's `<id>-manager` (it carries the team or may spawn one). */
const leads = (role: Role): boolean =>
  role.name === MANAGER_AGENT || role.name === CENTRAL_AGENT ||
  (role.name.endsWith(DIVISION_MANAGER_SUFFIX) && (role.prompt.includes(ROSTER_PLACEHOLDER) || !!role.tools?.some((t) => t === "Agent" || t.startsWith("Agent("))));

/** A prompt that has the heading already: a file we rendered and hired again, or the owner's own section. */
const HAS_SECTION_RE = /^## Check yourself[ \t]*\r?$/m;

/** The "Check yourself" section for this role's model and tools; "" for a manager, a model that needs none, or a prompt that has one. */
export function careBlock(role: Role): string {
  const care = careOf(roleModel(role));
  if (care === "none" || leads(role) || HAS_SECTION_RE.test(role.prompt)) return "";
  return canEdit(role) ? editText(care, canRun(role)) : readText(care);
}
