import { isAbsolute } from "node:path";
import type { Database } from "bun:sqlite";
import { notArchived } from "../db/sessions.archive.repository.ts";
import { CliError } from "../cli.error.ts";
import { gitRoot } from "../commands/policy.command.apply.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { projectKeyOf } from "../host/pins.ts";
import { existingOf, existsMessage, liveManagerOf, MANAGER_EXISTS, type ExistingManager } from "../managers/manager.live.ts";
import { call } from "./managers.id.api.ts";
import { str } from "./managers.service.ts";
import { pathOfId } from "./privacy.state.ts";

// POST /api/managers body → host `start` args, and the guard that keeps a project from getting a second manager by accident:
// a start that would launch a new manager next to a live one is refused (409 manager-exists) unless the body says
// `confirmNew: true`. The page asks first and a stale page lands here too, so the rule holds for every caller of the route.

/** Same shape as the hook's agent_type check; the host validates again before it reaches argv. */
const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const DIVISION_RE = /^[a-z][a-z0-9-]{0,30}$/;

/** `workspace` from a POST body (400 unless a boolean): marks a Workspace chat, which the idle reaper pauses sooner. */
export function workspaceFlag(body: Record<string, unknown>): { workspace?: true } {
  if (body.workspace !== undefined && typeof body.workspace !== "boolean") throw new CliError("workspace: expected true or false");
  return body.workspace ? { workspace: true } : {};
}

/** POST /api/managers body → `start` args; `cwd` defaults to the dashboard's git root. */
export function startArgs(body: Record<string, unknown>) {
  const cwd = body.cwd === undefined ? gitRoot() : pathOfId(str(body, "cwd"));
  if (!isAbsolute(cwd)) throw new CliError("cwd: must be an absolute path");
  const agent = body.agent === undefined ? undefined : str(body, "agent");
  if (agent !== undefined && !AGENT_RE.test(agent)) throw new CliError("agent: use 1-64 letters, digits, _ . : or -");
  const division = body.division === undefined ? undefined : str(body, "division");
  if (division !== undefined && !DIVISION_RE.test(division)) throw new CliError("division: use a division id (lowercase letters, digits, dashes)");
  const prompt = body.prompt === undefined ? undefined : str(body, "prompt", true);
  if (body.separate !== undefined && typeof body.separate !== "boolean") throw new CliError("separate: expected true or false");
  return { cwd, agent, ...(division ? { division } : {}), prompt, separate: body.separate as boolean | undefined, ...workspaceFlag(body) };
}

/** `confirmNew` from a POST body (400 unless a boolean): the owner chose to start another manager next to a live one. */
function confirmNewFlag(body: Record<string, unknown>): boolean {
  if (body.confirmNew !== undefined && typeof body.confirmNew !== "boolean") throw new CliError("confirmNew: expected true or false");
  return body.confirmNew === true;
}

/**
 * The live manager a start would duplicate, or null when the start may go ahead. A start without `separate` continues
 * the project's pinned manager (the host hands it back), so only a separate start, or one in a project with no pin, can
 * add a manager.
 */
export function duplicateOf(managers: readonly ManagerRecord[], cwd: string, separate: boolean | undefined, open: (sessionIds: string[]) => string[] = (ids) => ids): ExistingManager | null {
  const key = projectKeyOf(cwd);
  const mine = managers.filter((m) => m.projectKey === key);
  if (!separate && mine.some((m) => m.pinned)) return null;
  // A chat the owner archived is put away, not the project's manager; its session id is what the archive marks.
  const kept = new Set(open(mine.map((m) => m.sessionId ?? m.id)));
  const live = liveManagerOf(mine.filter((m) => kept.has(m.sessionId ?? m.id)));
  return live ? existingOf(live) : null;
}

/** 409 body of a refused start: the sentence, its code and the manager to open instead. */
const refused = (existing: ExistingManager) =>
  Response.json({ error: existsMessage(existing.label), code: MANAGER_EXISTS, existing }, { status: 409 });

/** Starts a manager for `body`, or answers 409 when the project already has a live one and `confirmNew` is not set. */
export async function startOrRefuse(db: Database, body: Record<string, unknown>, owner: boolean, start: (args: ReturnType<typeof startArgs> & { owner: boolean }) => Promise<Response>): Promise<Response> {
  const args = startArgs(body);
  // Two starts racing past this check can both start; acceptable: each is a click the owner made, and the host cap still holds.
  if (!confirmNewFlag(body)) {
    const { managers } = await call<{ managers: ManagerRecord[] }>({ verb: "list", args: {} });
    const existing = duplicateOf(managers, args.cwd, args.separate, (ids) => notArchived(db, ids, false));
    if (existing) return refused(existing);
  }
  return start({ ...args, owner });
}
