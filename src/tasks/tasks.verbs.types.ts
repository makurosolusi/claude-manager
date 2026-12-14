import type { Task, TaskAnalytics, TaskDetail, TaskDigest, TaskHistory, TaskPage, TaskPriority, TaskStatus } from "./tasks.types.ts";

/** Filters and keyset cursor of `tasks.list`; `agent` matches the assignee name or role, `q` the title. */
export interface TasksListArgs {
  project?: string;
  managerId?: string;
  agent?: string;
  status?: TaskStatus[];
  q?: string;
  /** 1-200, default 50. */
  limit?: number;
  /** `"<updatedAt>:<id>"` from the previous page's `next`. */
  cursor?: string;
}

/**
 * The task system's host verbs. `HostVerbs` extends this. Errors: 400 bad args (title ≤200, body ≤4000, comment ≤2000 after
 * control characters are stripped), 404 unknown task or manager. `by` = `owner:<deviceId|loopback>`.
 */
export interface TasksVerbs {
  "tasks.list": { args: TasksListArgs; result: TaskPage };
  "tasks.get": { args: { id: number; historyBefore?: number }; result: TaskDetail };
  "tasks.create": { args: { cwd: string; /** Absent: the task stays unassigned in todo and no manager is told. */ managerId?: string; title: string; body?: string; priority?: TaskPriority; parentId?: number; by: string }; result: { task: Task } };
  "tasks.priority": { args: { id: number; priority: TaskPriority; by: string }; result: { task: Task } };
  /** The owner moves a task to any status (board drag or Alt+←/→); `from` is the status the board showed, 409 when it moved since. */
  "tasks.status": { args: { id: number; status: TaskStatus; from: TaskStatus; by: string }; result: { task: Task } };
  "tasks.comment": { args: { id: number; text: string; by: string }; result: { history: TaskHistory } };
  /** `since` in epoch ms. */
  "tasks.analytics": { args: { since: number; project?: string }; result: TaskAnalytics };
  "tasks.digest": { args: Record<string, never>; result: TaskDigest };
}
