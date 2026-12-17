// Check script of every newcomer task: `bun check.ts <repo> <resultFile> <taskId>`; prints {pass, reasons[]}, exits 0 on a pass.
import { runNewcomerCheck } from "../eval.newcomer.tasks.ts";

const verdict = runNewcomerCheck(process.argv.slice(2));
console.log(JSON.stringify(verdict));
process.exit(verdict.pass ? 0 : 1);
