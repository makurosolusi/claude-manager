import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendAudit, safe } from "../commands/hook.audit.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import type { Act, Agent, Consequence, Place, Reason, Risk } from "./desktop.types.ts";

// The audit line of every desktop action, refusal and answer, in the policy audit (as browser.audit.ts).

/** The agent that acts, the second look at the picture, or the owner's own messages, which ordered it. */
export type Witness = "agent" | "look" | "owner";

export interface DesktopAudit {
  /** What happened: an action's verb, "see", "app" (a program brought to the front), or the owner's "answer" or "stop". */
  verb: Act["verb"] | "see" | "app" | "read" | "answer" | "stop";
  /** allow: ran, or the owner said yes. ask: the owner is asked. deny: refused, or the owner said no. */
  decision: "allow" | "ask" | "deny";
  agent: Agent | null;
  /** The app's name. Window titles and element names are never recorded: they can quote what is on screen. */
  app?: string;
  /** Why the owner is asked, or why it was refused. */
  note?: Risk | Reason;
  /** What it leads to by a witness's word, never the agent's own words for it, and whose word it is. With "owner" it went because he ordered it; his words are never passed in. */
  leads?: Consequence;
  by?: Witness;
  /** Only on an "answer": a manager chat gave it, not the owner. */
  byManager?: true;
  /** Characters typed; the text itself is never passed in. */
  typed?: number;
  /** Notifications closed; no text of them is ever passed in. */
  closed?: number;
  /** Where, when it was not the window in front; of a window named by its title only this word. */
  place?: Place["at"] | "screen";
}

/** Longest app name kept. */
const APP_MAX = 80;

/** One line in the audit; returns an error text instead of throwing, or null. */
export function auditDesktop(a: DesktopAudit, now = new Date()): string | null {
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    return `desktop ${a.verb}: audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  const command = [a.verb, a.place && `in ${a.place}`, a.note, a.by === "owner" ? "ordered in the owner's own words" : a.leads && `leads ${a.leads} by ${a.by}`, a.byManager && "by a manager, not the owner", a.typed === undefined ? "" : `typed ${a.typed} characters`,
    a.closed === undefined ? "" : `closed ${a.closed} notifications`].filter(Boolean).join(" ");
  return appendAudit({
    ts: now.toISOString(), session_id: safe(a.agent?.id), agent_id: null, role: "desktop", tool: "claude-manager", cap: "desktop",
    decision: a.decision, rule: `desktop:${a.verb}`, mode: null,
    detail: { ...(a.agent ? { agent: a.agent.name.slice(0, APP_MAX) } : {}), ...(a.app ? { target: a.app.slice(0, APP_MAX) } : {}), command },
  });
}
