import type { Database } from "bun:sqlite";
import { RULES_MAX } from "./config.ts";
import { writeAudit } from "./triage.audit.ts";
import type { NewRule, RuleAction, RuleMatch } from "./validate.triage.ts";

export interface Rule { id: number; match: RuleMatch; action: RuleAction; enabled: boolean; createdAt: number }
interface RawRule { id: number; match_json: string; action_json: string; enabled: number; created_at: number }
const toRule = (r: RawRule): Rule => ({ id: r.id, match: JSON.parse(r.match_json) as RuleMatch, action: JSON.parse(r.action_json) as RuleAction, enabled: r.enabled === 1, createdAt: r.created_at });

/** The facts a rule can look at. `text` is title and body. */
export interface RuleSubject { project: string; kind: string; text: string; category: string | null }

/** True when every key of the match holds (an empty match never reaches here: the validator refuses it). */
export function matches(m: RuleMatch, s: RuleSubject): boolean {
  return (m.project === undefined || m.project === s.project)
    && (m.kind === undefined || m.kind === s.kind)
    && (m.category === undefined || m.category === s.category)
    && (m.textContains === undefined || s.text.toLowerCase().includes(m.textContains.toLowerCase()));
}

/** One page of rules, oldest first (the order they are applied in); `after` is an id cursor. */
export function listRules(db: Database, q: { limit: number; after?: number }): { rules: Rule[]; nextAfter: number | null } {
  const rows = db.query("SELECT id, match_json, action_json, enabled, created_at FROM rule WHERE id > ? ORDER BY id LIMIT ?").all(q.after ?? 0, q.limit + 1) as RawRule[];
  const page = rows.slice(0, q.limit);
  return { rules: page.map(toRule), nextAfter: rows.length > q.limit ? page[page.length - 1]!.id : null };
}

/** Every enabled rule in creation order (at most RULES_MAX exist): one query for the submit path. */
export const enabledRules = (db: Database): Rule[] =>
  (db.query("SELECT id, match_json, action_json, enabled, created_at FROM rule WHERE enabled = 1 ORDER BY id").all() as RawRule[]).map(toRule);

/** Stores a rule and audits it; null when RULES_MAX rules exist already. */
export function createRule(db: Database, r: NewRule, now = Date.now()): Rule | null {
  return db.transaction(() => {
    if ((db.query("SELECT COUNT(*) AS n FROM rule").get() as { n: number }).n >= RULES_MAX) return null;
    const id = Number(db.query("INSERT INTO rule (match_json, action_json, enabled, created_at) VALUES (?,?,1,?)").run(JSON.stringify(r.match), JSON.stringify(r.action), now).lastInsertRowid);
    writeAudit(db, "admin", null, "rule-create", { ruleId: id, ...r }, now);
    return { id, match: r.match, action: r.action, enabled: true, createdAt: now };
  })();
}

/** Switches a rule on or off and audits it; null for an unknown id. */
export function toggleRule(db: Database, id: number, enabled: boolean, now = Date.now()): Rule | null {
  return db.transaction(() => {
    if (db.query("UPDATE rule SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id).changes === 0) return null;
    writeAudit(db, "admin", null, "rule-toggle", { ruleId: id, enabled }, now);
    return toRule(db.query("SELECT id, match_json, action_json, enabled, created_at FROM rule WHERE id = ?").get(id) as RawRule);
  })();
}

/** Deletes a rule and audits it; false for an unknown id. */
export function deleteRule(db: Database, id: number, now = Date.now()): boolean {
  return db.transaction(() => {
    if (db.query("DELETE FROM rule WHERE id = ?").run(id).changes === 0) return false;
    writeAudit(db, "admin", null, "rule-delete", { ruleId: id }, now);
    return true;
  })();
}
