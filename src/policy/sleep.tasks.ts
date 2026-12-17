// Pure helpers for the sleep Stop hook: which open tasks a "SLEEP-REPORT: DONE" report leaves unexplained.

export interface OpenTask { id: string; text: string }

const TITLE_MAX = 80;
const SHOWN_MAX = 5;
const KEY_MAX = 40;
const QUEUED = /queued for the owner/i;
const NEXT_SECTION = /^(?:#{1,6}\s|[\s*_]*(?:decisions|not done)\b)/i;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The text under the "Queued for the owner" heading, up to the next heading; "" when there is none. */
export function queuedSection(message: string): string {
  const lines = message.split(/\r?\n/);
  const start = lines.findIndex((l) => QUEUED.test(l));
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => NEXT_SECTION.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

/** Tasks the report's queued section does not name (by id, or by the first words of the task). */
export function uncoveredTasks(message: string, tasks: readonly OpenTask[]): OpenTask[] {
  const queued = norm(queuedSection(message));
  return tasks.filter((t) => {
    const key = norm(t.text).slice(0, KEY_MAX);
    return !(new RegExp(`\\b${t.id}\\b`, "i").test(queued) || (key && queued.includes(key)));
  });
}

/** The send-back reason: up to 5 titles of the open tasks. */
export function openTasksReason(open: readonly OpenTask[]): string {
  const titles = open.slice(0, SHOWN_MAX).map((t) => t.text.slice(0, TITLE_MAX)).join("; ");
  return `Your report says done, but these tasks are still open: ${titles}. Pick the next one that is not blocked by the owner and keep going. ` +
    `A task that waits on the owner's answer or decision: TaskUpdate it with owner "owner". ` +
    `Stop only when every remaining task is marked owner-blocked in your report under 'Queued for the owner', then write the report again.`;
}
