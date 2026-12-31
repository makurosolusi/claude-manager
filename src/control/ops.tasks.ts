import { briefText } from "../tasks/tasks.brief.ts";
import type { Field, Op } from "./control.types.ts";

// Operations on the task inbox and on research and plan documents. They go through the same routes as the Tasks page.

const T = "/api/tasks";
/** Priority 0 to 3 in words, in order (tasks.types PRIORITY_LABELS). */
const PRIORITY_WORDS: readonly string[] = ["urgent", "high", "normal", "low"];
const text = (name: string, o: Partial<Field> = {}): Field => ({ name, type: "text", ...o });

export const TASK_OPS: readonly Op[] = [
  { id: "tasks.show", method: "GET", path: `${T}/:task/brief`, summary: "One task by its number (T-12 or 12), as #T-12 in a message names it: title, state, why, steps, last changes; its project may be another one than yours", text: briefText },
  { id: "tasks.inbox", method: "GET", path: `${T}/inbox`, summary: "Owner requests not filed yet (file each with tasks.file)",
    fields: [text("manager", { hint: "id" }), text("project", { hint: "key" }), { name: "limit", type: "int" }] },
  { id: "tasks.file", method: "POST", path: `${T}/inbox/file`, summary: "File inbox requests: a new task, a merge into an open task, a question, or drop (wishes: one per line; stillWrong, for merge: true when he says work you already did still fails or is not what he asked; false for a new wish or a question; minutes: your estimate of the whole request, so light work goes before hard work)",
    fields: [{ name: "row", type: "int", required: true }, text("action", { required: true, values: ["new", "merge", "question", "drop"] }), text("title"), text("body"),
      { name: "into", type: "int" }, text("priority", { values: PRIORITY_WORDS }), { name: "force", type: "bool" },
      text("wishes"), text("answer"), { name: "stillWrong", type: "bool" }, { name: "minutes", type: "int" }],
    // "new" reads better than the route's "task" next to merge and question; priority goes as its number, wishes as a list.
    body: ({ row, action, priority, wishes, ...rest }) => ({ ...rest, action: action === "new" ? "task" : action, ids: [row], ...(priority === undefined ? {} : { priority: PRIORITY_WORDS.indexOf(priority as string) }),
      ...(wishes === undefined ? {} : { wishes: (wishes as string).split("\n").map((w) => w.trim()).filter(Boolean) }) }) },
  { id: "tasks.rename", method: "POST", path: `${T}/:id/rename`, summary: "Retitle an owner request of your own project (the old title stays in its history; a title the owner typed stays)",
    fields: [text("title", { required: true }), text("label", { hint: "short-name" })] },
  { id: "tasks.doc-new", method: "POST", path: `${T}/docs`, summary: "Create a research or plan file under docs/ and its board card",
    fields: [text("cwd", { required: true, hint: "dir" }), text("kind", { required: true, values: ["research", "plan"] }), text("title", { required: true })] },
  { id: "tasks.promote", method: "POST", path: `${T}/:id/promote`, summary: "Turn a research card into a plan file", body: () => ({}) },
  { id: "tasks.close", method: "POST", path: `${T}/:id/close`, summary: "Close a research or plan card with a reason", fields: [text("reason", { required: true })] },
];
