import type { Field, Op, Values } from "./control.types.ts";
import { markMessage } from "./message.mark.ts";
import { managersListText, managersShowText, outsideListText } from "./ops.text.ts";

// Operations on managers, their workers and their approvals (all through the host, as the page does).

const M = "/api/managers";
const one = (v: Values) => `${M}/${encodeURIComponent(String(v.id))}`;
const text = (name: string, o: Partial<Field> = {}): Field => ({ name, type: "text", ...o });
export { markMessage };

export const MANAGER_OPS: readonly Op[] = [
  { id: "managers.list", method: "GET", path: M, text: managersListText, summary: "Host managers and other live sessions" },
  { id: "managers.outside", method: "GET", path: `${M}/outside`, text: outsideListText, summary: "Live sessions the host does not own" },
  { id: "managers.show", method: "GET", path: `${M}/:id`, text: managersShowText, summary: "One manager: status, what it waits on, health, open approvals" },
  { id: "managers.transcript", method: "GET", path: `${M}/:id/transcript`, summary: "A manager's conversation, newest page", fields: [{ name: "limit", type: "int" }, { name: "before", type: "int" }] },
  { id: "managers.matter", method: "GET", path: `${M}/:id/matter`, summary: "The whole matter behind a message or a request (give either)", fields: [{ name: "message", type: "text", hint: "message id", either: true }, { name: "task", type: "int", either: true }] },
  { id: "managers.self-work", method: "GET", path: `${M}/self-work`, summary: "How much managers did themselves", fields: [{ name: "ids", type: "text", required: true, hint: "id,..." }] },
  { id: "managers.start", method: "POST", path: M, summary: "Start (or continue) a project's manager; --new starts another next to a live one", startsHost: true,
    fields: [text("cwd", { hint: "dir" }), text("agent", { hint: "name" }), text("prompt", { hint: "text" }), { name: "separate", type: "bool" }, { name: "new", type: "bool", consent: true }],
    body: ({ new: confirmNew, ...v }, c) => ({ ...v, ...(confirmNew === true ? { confirmNew: true } : {}), ...(v.prompt === undefined ? {} : { prompt: markMessage(v.prompt, c) }) }) },
  { id: "managers.continue", method: "POST", path: `${M}/continue`, summary: "Continue an outside session as a manager", startsHost: true,
    fields: [text("sessionId", { required: true, hint: "session" }), text("mode", { required: true, values: ["resume", "fork"] }), text("cwd", { hint: "dir" })] },
  { id: "managers.message", method: "POST", path: `${M}/:id/messages`, summary: "Send a manager a message (marked with its sender; never an owner order)", fields: [text("text", { required: true })],
    body: (v, c) => ({ text: markMessage(v.text, c), uuid: crypto.randomUUID() }) },
  { id: "managers.interrupt", method: "POST", path: `${M}/:id/interrupt`, summary: "Stop the current turn", body: () => ({}) },
  { id: "managers.stop", method: "POST", path: `${M}/:id/stop`, summary: "Stop a manager (resumable)", destructive: true, before: one, body: () => ({}) },
  { id: "managers.resume", method: "POST", path: `${M}/:id/recover`, summary: "Resume a stopped or crashed manager, or start over from its vault or brain", startsHost: true,
    fields: [text("how", { values: ["resume", "vault", "new", "brain"] }), { name: "note", type: "bool" }], body: (v) => ({ how: "resume", ...v }) },
  { id: "managers.forget", method: "DELETE", path: `${M}/:id`, summary: "Drop a manager and its pin (the transcript stays)", destructive: true, before: one },
  { id: "managers.rename", method: "POST", path: `${M}/:id/rename`, summary: "Name a manager (none clears it)", fields: [text("name", { required: true, nullable: true, hint: "text|none" })] },
  { id: "managers.callname", method: "POST", path: `${M}/:id/callname`, summary: "Set a manager's call name, unique on this device (none picks a new name)", fields: [text("name", { required: true, nullable: true, hint: "text|none" })] },
  { id: "managers.default", method: "POST", path: `${M}/:id/pin`, summary: "Make a manager its project's default, or not", fields: [{ name: "on", type: "bool", required: true }] },
  { id: "managers.mode", method: "POST", path: `${M}/:id/mode`, summary: "Switch between chat and terminal", before: one, fields: [text("mode", { required: true, values: ["chat", "terminal"] }), { name: "force", type: "bool" }] },
  { id: "managers.division", method: "POST", path: `${M}/:id/division`, summary: "Switch a manager to another division's manager after its current turn", fields: [text("division", { required: true, hint: "division" })] },
  { id: "managers.model", method: "POST", path: `${M}/:id/model`, summary: "Set a manager's model (none = the role's default)", fields: [text("model", { required: true, nullable: true, hint: "model|none" })] },
  { id: "managers.effort", method: "POST", path: `${M}/:id/effort`, summary: "Set how hard a manager thinks (none = Claude Code's own default)", fields: [text("effort", { required: true, nullable: true, hint: "low|medium|high|xhigh|max|none" })] },
  { id: "managers.checkpoint", method: "POST", path: `${M}/:id/checkpoint`, summary: "Save a brain checkpoint now", body: () => ({}) },
  { id: "managers.host-start", method: "POST", path: `${M}/host`, summary: "Start the manager host", body: () => ({}) },
  { id: "managers.dismiss", method: "POST", path: `${M}/host/dismiss`, summary: "Dismiss a host warning", fields: [text("code", { required: true, hint: "code" })] },
  { id: "managers.approvals", method: "GET", path: "/api/approvals", summary: "Approvals waiting for the owner" },
  { id: "managers.approval-history", method: "GET", path: "/api/approvals/history", summary: "Answered approvals" },
  ...(["approve", "deny"] as const).map((verb): Op => ({
    id: `managers.${verb}`, method: "POST", path: "/api/approvals/:id/manager",
    summary: `${verb === "approve" ? "Allow" : "Deny"} one pending approval of your own worker (once; on unless the owner turned managerApprovals off)`,
    fields: [text("reason", { required: true, hint: "why" }), text("risk", { values: ["low", "medium", "high"] })],
    body: (v) => ({ ...v, decision: verb === "approve" ? "allow" : "deny" }),
  })),
  { id: "workers.list", method: "GET", path: `${M}/:id/workers`, summary: "A manager's workers" },
  ...(["stop", "pause", "resume"] as const).map((a): Op => ({
    id: `workers.${a}`, method: "POST", path: `${M}/:id/workers/:task/${a}`, summary: `${a[0]!.toUpperCase()}${a.slice(1)} one worker`,
    ...(a === "stop" ? { destructive: true as const, before: (v: Values) => `${one(v)}/workers` } : {}), fields: [{ name: "force", type: "bool" }],
  })),
  { id: "workers.stop-all", method: "POST", path: `${M}/:id/workers/stop-all`, summary: "Stop every worker of a manager", destructive: true, before: (v) => `${one(v)}/workers`,
    fields: [{ name: "force", type: "bool" }], body: (v) => ({ ...v, confirm: true }) },
  { id: "brain.projects", method: "GET", path: "/api/brain", summary: "Project brains (change notes: claude-manager brain)" },
  { id: "brain.show", method: "GET", path: "/api/brain/:key", summary: "One project's brain" },
  { id: "brain.history", method: "GET", path: "/api/brain/:key/history", summary: "Changes to a project's brain", fields: [{ name: "limit", type: "int" }] },
  { id: "brain.global", method: "GET", path: "/api/brain/_global", summary: "Notes for every project, and candidates", fields: [text("key", { hint: "key" })] },
  { id: "brain.candidate", method: "POST", path: "/api/brain/_global/candidates/:id", summary: "Promote a note to every project, or dismiss the suggestion", fields: [text("action", { required: true, values: ["promote", "dismiss"] })] },
  { id: "brain.undo", method: "POST", path: "/api/brain/:key/undo", summary: "Undo one change of a project's brain (its time is in brain.history)", fields: [text("ts", { required: true, hint: "time" })] },
  { id: "brain.merge", method: "POST", path: "/api/brain/:key/merge", summary: "Move a worker worktree's notes into its project, keeping author and time (owner only; undo each side with brain.undo)",
    fields: [text("from", { required: true, hint: "key" })] },
];
