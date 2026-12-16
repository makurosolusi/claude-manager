import type { Database } from "bun:sqlite";
import { writeAudit } from "./triage.audit.ts";
import { classify, type Category, type Priority } from "./triage.classify.ts";
import { enabledRules, matches } from "./triage.rules.ts";
import { findSimilar } from "./triage.similar.ts";
import { spamReason } from "./triage.spam.ts";
import { ownersOf } from "./tokens.store.ts";
import type { NewFeedback } from "./validate.ts";

/** The triage outcome of one new item, written with a single UPDATE. */
interface Outcome { status: "new" | "spam"; category: Category | null; priority: Priority; assignedTo: string | null; groupId: number | null; labels: string[] }

/**
 * Triages a freshly inserted item inside the submit transaction: guesses category and priority, catches spam, joins the group
 * of its best near-duplicate, assigns the project owner, then applies the enabled rules in creation order. Automatic steps and
 * every rule application are audited. Never throws on content; the item is stored either way.
 */
export function triageNew(db: Database, id: number, f: NewFeedback, ipHash: string, now = Date.now()): void {
  const text = `${f.title}\n${f.body}`;
  const guess = classify(f.kind, f.title, f.body);
  const out: Outcome = { status: "new", category: guess.category, priority: guess.priority, assignedTo: null, groupId: null, labels: [] };

  const reason = spamReason(db, text, ipHash, id, now);
  if (reason) {
    out.status = "spam";
    writeAudit(db, "system", id, "spam", { reason }, now);
  }
  // Spam gets its group and assignee too, so undoing the spam guess leaves a complete item.
  const similar = findSimilar(db, f.project, f.title, f.body, id);
  if (similar) {
    out.groupId = similar.groupId ?? similar.id;
    if (similar.groupId === null) db.query("UPDATE feedback SET group_id = ? WHERE id = ?").run(similar.id, similar.id);
    writeAudit(db, "system", id, "group", { with: similar.id, groupId: out.groupId, score: Math.round(similar.score * 100) / 100 }, now);
  }
  out.assignedTo = f.project ? (ownersOf(db, f.project)[0] ?? null) : null;

  for (const rule of enabledRules(db)) {
    if (!matches(rule.match, { project: f.project, kind: f.kind, text, category: out.category })) continue;
    const a = rule.action;
    if (a.category) out.category = a.category;
    if (a.priority) out.priority = a.priority;
    if (a.assign) out.assignedTo = a.assign;
    if (a.status) out.status = a.status;
    if (a.label && !out.labels.includes(a.label)) out.labels.push(a.label);
    writeAudit(db, `rule:${rule.id}`, id, "rule", { action: a }, now);
  }

  db.query("UPDATE feedback SET status = ?, category = ?, priority = ?, assigned_to = ?, group_id = ?, labels = ? WHERE id = ?")
    .run(out.status, out.category, out.priority, out.assignedTo, out.groupId, JSON.stringify(out.labels), id);
}
