import type { Op } from "./control.types.ts";
import { CORE_OPS } from "./ops.core.ts";
import { MANAGER_OPS } from "./ops.managers.ts";
import { PRESET_OPS } from "./ops.presets.ts";
import { SYSTEM_OPS } from "./ops.system.ts";

// Every API route has an operation, another command that does it, or an exemption with its reason (control.parity.test.ts).

export const OPS: readonly Op[] = [...CORE_OPS, ...MANAGER_OPS, ...SYSTEM_OPS, ...PRESET_OPS];
export const findOp = (id: string): Op | undefined => OPS.find((o) => o.id === id);

/** A write another command already does, with that command's own rules. */
export interface Elsewhere { method: string; path: string; cli: string }
export const ELSEWHERE: readonly Elsewhere[] = [
  { method: "POST", path: "/api/agents/hire", cli: "hire ref" },
  { method: "POST", path: "/api/nodes", cli: "nodes add" },
  { method: "DELETE", path: "/api/nodes/:name", cli: "nodes rm" },
  { method: "POST", path: "/api/nodes/:name/attended", cli: "nodes attended" },
  { method: "POST", path: "/api/nodes/:name/ack", cli: "nodes ack" },
  { method: "POST", path: "/api/remotes", cli: "remotes add" },
  { method: "POST", path: "/api/remotes/:name/tunnel", cli: "remotes tunnel" },
  { method: "PATCH", path: "/api/remotes/:name", cli: "remotes edit" },
  { method: "POST", path: "/api/agent-file/install", cli: "hire path" },
  { method: "POST", path: "/api/managers/host/restart", cli: "host restart" },
  { method: "POST", path: "/api/divisions", cli: "divisions add" },
  { method: "PATCH", path: "/api/divisions/:id", cli: "divisions edit" },
  { method: "DELETE", path: "/api/divisions/:id", cli: "divisions rm" },
  { method: "POST", path: "/api/divisions/:id/roster", cli: "divisions assign" },
  { method: "POST", path: "/api/divisions/:id/projects", cli: "divisions default" },
  { method: "POST", path: "/api/market/markets", cli: "market add" },
  { method: "DELETE", path: "/api/market/markets/:name", cli: "market remove" },
  { method: "PUT", path: "/api/sounds", cli: "sounds set" },
  { method: "POST", path: "/api/sounds/test", cli: "sounds test" },
  { method: "POST", path: "/api/sounds/upload", cli: "sounds add" },
  { method: "POST", path: "/api/sounds/adopt", cli: "sounds adopt" },
  { method: "POST", path: "/api/market/hire", cli: "market hire" },
  { method: "POST", path: "/api/market/update", cli: "market update" },
  { method: "POST", path: "/api/market/fire", cli: "market fire" },
  { method: "POST", path: "/api/market/refresh", cli: "market list" },
  { method: "PATCH", path: "/api/autopilot", cli: "config set" },
  { method: "PUT", path: "/api/config", cli: "config set" },
  { method: "PUT", path: "/api/policy", cli: "protect ask" },
  { method: "PATCH", path: "/api/policy/rows/:row", cli: "policy set" },
  { method: "PUT", path: "/api/policy/sleep", cli: "sleep on" },
  { method: "DELETE", path: "/api/policy/sleep", cli: "sleep off" },
  { method: "DELETE", path: "/api/authority/grants/:id", cli: "grant revoke" },
  { method: "POST", path: "/api/machine/cleanup/preview", cli: "machine cleanup" },
  { method: "POST", path: "/api/brain/_global/items", cli: "brain add" },
  { method: "POST", path: "/api/brain/_global/items/:id", cli: "brain edit" },
  { method: "POST", path: "/api/brain/_global/move", cli: "brain move" },
  { method: "POST", path: "/api/brain/:key/items/:id", cli: "brain pin" },
  { method: "PUT", path: "/api/brain/:key", cli: "brain edit" },
  { method: "POST", path: "/api/reminders", cli: "remind add" },
  { method: "PATCH", path: "/api/reminders/:id", cli: "remind edit" },
  { method: "POST", path: "/api/reminders/:id/snooze", cli: "remind snooze" },
  { method: "DELETE", path: "/api/reminders/:id", cli: "remind rm" },
  { method: "POST", path: "/api/jobs", cli: "jobs add" },
  { method: "POST", path: "/api/jobs/:id/pause", cli: "jobs pause" },
  { method: "POST", path: "/api/jobs/:id/resume", cli: "jobs resume" },
  { method: "POST", path: "/api/jobs/:id/extend", cli: "jobs extend" },
  { method: "PATCH", path: "/api/jobs/:id", cli: "jobs edit" },
  { method: "POST", path: "/api/jobs/:id/run", cli: "jobs run" },
  { method: "DELETE", path: "/api/jobs/:id", cli: "jobs rm" },
];

/** A write no command offers, and why. */
export interface Exempt { method: string; path: string; reason: string }
const CONSENT = "the owner's own consent: an agent answering it would approve itself";
export const EXEMPT: readonly Exempt[] = [
  { method: "POST", path: "/api/approvals/:id", reason: CONSENT },
  { method: "POST", path: "/api/tasks", reason: "dashboard only: the owner adds a task on the Tasks page and it reaches the manager as a note; the manager creates its own tasks with TaskCreate, which the host mirrors" },
  { method: "POST", path: "/api/tasks/:id/priority", reason: "dashboard only: the owner's own priority change on the Tasks page, sent to the manager as a note; the manager sets priority through TaskCreate/TaskUpdate" },
  { method: "POST", path: "/api/tasks/:id/comments", reason: "dashboard only: the owner's own comment on a task, sent to the manager as a note; a manager's notes live in the task's history through its worker reports" },
  { method: "POST", path: "/api/policy/requests/:id", reason: CONSENT },
  { method: "POST", path: "/api/agents/:name/upstream", reason: "dashboard only in v1: keep mine / take upstream is a review of a diff the owner reads on the agent page" },
  { method: "POST", path: "/api/devices/pair", reason: "pairing: the phone sends its one-time code" },
  { method: "POST", path: "/api/market/publish", reason: "owner only: it uploads the owner's agents under their market account; an agent publishes through the CLI's `market publish` with the saved token (it never reads it), unless the owner turned marketAgentPublish off; this route is the dashboard's" },
  { method: "PUT", path: "/api/market/token", reason: "owner only: it holds the owner's market publish token, which an agent must neither set nor read; the CLI's `market token set` reads it from stdin, never argv" },
  { method: "DELETE", path: "/api/market/token", reason: "owner only: the owner's own removal of their market publish token (`market token clear`)" },
  { method: "PUT", path: "/api/claude/connections", reason: "dashboard only: it holds the owner's API tokens, which an agent must neither set nor read; the route refuses agent callers and the agent guard blocks the file" },
  { method: "POST", path: "/api/claude/connections/test", reason: "dashboard only: it spends the owner's tokens on the owner's own endpoint, so the owner starts it from the Connections card" },
  { method: "POST", path: "/api/claude/connections/restore", reason: "dashboard only: the owner restores an earlier version of their own token list after reading the backups list" },
  { method: "POST", path: "/api/claude/connections/use", reason: "dashboard only: the owner's Switch now picks which of their tokens every chat uses; the owner runs `claude-manager connection use <name>` in their own terminal (refused in an agent session)" },
  { method: "POST", path: "/api/managers/:id/connection-restart", reason: "dashboard only: the owner's Restart when idle / Restart with <next> health action moves a manager onto another of their Claude connections; the route refuses agent callers" },
  { method: "POST", path: "/api/claude/connections/import-host-env", reason: "dashboard only: the owner's Move to Connections for a token in the host's own environment; an agent must not move or read tokens, and the route refuses agent callers" },
  { method: "POST", path: "/api/claude/connections/import-env", reason: "dashboard only: the owner's Move to Connections click moves a token out of a Claude settings file; an agent must not move or read tokens" },
  { method: "PUT", path: "/api/claude/binary", reason: "owner only: it picks the program the host runs, so an agent must not set it; the owner uses the Claude page (loopback-only) or config set claudePath in their own terminal (refused in an agent session)" },
  { method: "POST", path: "/api/claude/auth/login", reason: "dashboard only: the owner signs in in their own browser on this computer; an agent must not start or finish a sign-in for them" },
  { method: "POST", path: "/api/claude/auth/login/cancel", reason: "dashboard only: the owner's own cancel of the sign-in they started" },
  { method: "POST", path: "/api/workspace/upload", reason: "dashboard only: the browser sends raw file bytes (a dropped file or pasted image); an agent writes files with its own tools" },
  { method: "PUT", path: "/api/workspace/files/text", reason: "dashboard only: the Workspace editor saves a file with an etag check; an agent edits files with its own tools" },
  { method: "POST", path: "/api/workspace/files/ops", reason: "dashboard only: the Workspace file tree creates, renames and deletes with the owner's click and confirmation; an agent uses its own tools" },
  { method: "POST", path: "/api/workspace/changes/undo", reason: "dashboard only: Undo restores the owner's files from the shadow history after the owner has seen the diff; an agent must not roll back files itself" },
  { method: "POST", path: "/api/workspace/open", reason: "dashboard only: the browser's Open folder dialog on this computer; from Terminal `claude-manager projects add <dir>` does the same" },
  { method: "POST", path: "/api/workspace/create", reason: "dashboard only: New project creates a folder the owner named and picked on this computer; an agent creates folders with its own tools" },
  { method: "PUT", path: "/api/workspace/sidebar", reason: "dashboard only: the owner arranges the Workspace projects sidebar (groups, order, pins, unread); the route refuses agent callers" },
  { method: "POST", path: "/api/workspace/chats/trash", reason: "dashboard only: the owner deletes Workspace chats to the trash; the route refuses agent callers and running chats" },
  { method: "POST", path: "/api/workspace/shells", reason: "dashboard only: interactive terminal, the owner types into it on this computer; an agent runs commands with its own tools" },
  { method: "DELETE", path: "/api/workspace/shells", reason: "dashboard only: interactive terminal, the owner closes the tab on this computer" },
  { method: "POST", path: "/api/workspace/preview", reason: "dashboard only: the owner opens a web preview of a project on this computer; an agent runs and checks its own dev server" },
  { method: "DELETE", path: "/api/workspace/preview", reason: "dashboard only: the owner closes the preview tab on this computer" },
  { method: "POST", path: "/api/workspace/chats/untrash", reason: "dashboard only: Undo of a chat delete; the route refuses agent callers" },
  { method: "POST", path: "/api/workspace/chats/archive-stale", reason: "dashboard only: the owner's Clean up of old chats; the route refuses agent callers" },
  { method: "POST", path: "/api/workspace/projects/clean", reason: "dashboard button; the same cleanup is the CLI command `claude-manager projects clean`, and the route refuses agent callers" },
  { method: "POST", path: "/api/workspace/worktree", reason: "dashboard only: the owner removes a clean, merged git worktree from the sidebar; the route refuses agent callers" },
  { method: "POST", path: "/api/managers/:id/permission-mode", reason: "dashboard only in v1: the Workspace chat's mode chip; an agent session sets its own mode with Shift+Tab or --permission-mode" },
  { method: "POST", path: "/api/devices/pair-code", reason: "pairing: the code is a credential, shown only by `claude-manager devices pair`" },
  { method: "POST", path: "/api/managers/host/claude-update", reason: "dashboard only, this computer only: it installs software for the owner; from Terminal the owner runs `claude update`" },
];
