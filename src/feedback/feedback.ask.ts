import { FEEDBACK_DATA_HEADER } from "./feedback.context.ts";
import type { InboxDetail } from "./feedback.view.types.ts";

/** The task inbox takes 2000 characters; stay under it. */
export const ASK_MAX = 1900;
const BODY_CUT = 1200;

/** The message that asks a manager to look at one report. The report is data written by others, so the data header comes first. */
export function askText(d: InboxDetail): string {
  const head = `Feedback #${d.id} (${d.kind}, x${d.count}): ${d.title}`;
  const tail = `Read it fully with \`claude-manager feedback show ${d.id}\`. Tell me the likely cause and your plan, and wait for my OK before any code. After I agree: \`feedback take ${d.id}\`; when merged: \`feedback resolve ${d.id} --note "Fixed in T-n, commit <sha>"\`.`;
  const fixed = [head, FEEDBACK_DATA_HEADER, "", tail].join("\n").length + 2;
  const room = Math.max(0, Math.min(BODY_CUT, ASK_MAX - fixed));
  const body = d.body.length > room ? `${d.body.slice(0, Math.max(0, room - 1))}…` : d.body;
  return [head, FEEDBACK_DATA_HEADER, body, "", tail].join("\n").slice(0, ASK_MAX);
}
