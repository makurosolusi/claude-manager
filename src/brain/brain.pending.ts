// Notes that wait on the owner go stale: the thing they wait on is often resolved later. This tags them with their date
// so a manager re-checks the live state before asking. No imports: the policy hook loads this file.

const PENDING =
  /\bowner\W+(?:decision|answer|yes|review)\b|\b(?:pending|awaiting|waiting\s+(?:for|on))\s+(?:the\s+)?owner\b|\bneeds?\s+(?:the\s+)?owner\b|^\s*owner\s*:/i;
const TASK_REF = /\bT-(\d+)\b/g;

/** True when the note says something waits on the owner (his decision, answer, yes or review). */
export const isOwnerPending = (text: string): boolean => PENDING.test(text);

/** The tag for a pending note: its date (not an age, so the text is the same on every start) and the re-check duty. */
export const pendingTag = (text: string, at: string): string => {
  if (!isOwnerPending(text)) return "";
  const day = /^\d{4}-\d{2}-\d{2}/.exec(at)?.[0];
  return ` (owner-pending${day ? ` since ${day}` : ""}: re-check live state before asking)`;
};

/** The task ids (`T-14`) named in the text, once each. */
export const taskRefs = (text: string): string[] => [...new Set([...text.matchAll(TASK_REF)].map((m) => `T-${m[1]}`))];
