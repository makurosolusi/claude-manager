/**
 * SQL: the task in row `t` is held. A hold counts only while the task is `backlog` and no status row is newer than the decision
 * that made it, so a move by anything else (an older binary too) voids it for good.
 */
export const heldSql = (t: string): string => `(${t}.status = 'backlog' AND EXISTS (SELECT 1 FROM task_holds hold WHERE hold.task_id = ${t}.id AND NOT EXISTS (
  SELECT 1 FROM task_history moved WHERE moved.task_id = hold.task_id AND moved.kind = 'status'
  AND moved.id > (SELECT COALESCE(MAX(id), 0) FROM task_history WHERE task_id = hold.task_id AND field = 'decision'))))`;
