import { CliError } from "../cli.error.ts";
import { auditStop } from "../machine/process.stop.audit.ts";
import { lookProcess, stopProcess, type StopOpts, type StopTarget, type StopWho } from "../machine/process.stop.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { fail, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/machine/stop/preview { pid }: what the confirm dialog shows (command line, start time) for one pid.
// POST /api/machine/stop { pid, startedAt, commandId, confirm: true }: stops that ONE pid if it still has that start time
// and command line. Owner's page on this computer only (an agent is refused and audited); every attempt is audited.

export const STOP_PREVIEW_PATH = "/api/machine/stop/preview";
export const STOP_PATH = "/api/machine/stop";
const FORBIDDEN = 403;
const BAD_REQUEST = 400;
const CONFLICT = 409;

const isPid = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/** The target from a request body, or null unless every identity field and `confirm: true` are there. */
function targetOf(b: Record<string, unknown>): StopTarget | null {
  const { pid, startedAt, commandId } = b;
  if (b.confirm !== true || !isPid(pid) || typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt)) || typeof commandId !== "string" || !commandId) return null;
  return { pid, startedAt, commandId };
}

async function handle(req: Request, path: string, session: Parameters<ApiModule["write"]>[3], port: number, opts: StopOpts): Promise<Response> {
  const caller = callerOfRequest(req);
  const who: StopWho = { agent: !!caller?.agent, id: caller?.id ?? null };
  const audit = opts.audit ?? auditStop;
  const refuse = (status: number, error: string, b?: Record<string, unknown>) => {
    const warn = audit(who, isPid(b?.pid) ? b.pid : 0, "-", `refused: ${error}`);
    if (warn) console.warn(`machine: ${warn}`);
    return fail(status, error);
  };
  try {
    ownerOnly(caller, "stop a process on this computer");
  } catch (err) {
    if (err instanceof CliError) return refuse(FORBIDDEN, err.message);
    throw err;
  }
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
  if (!checked.ok) return checked.res;
  const b = (checked.body ?? {}) as Record<string, unknown>;
  if (!isLocal(req, new URL(req.url), port)) return refuse(FORBIDDEN, "Processes stop only on the computer that runs claude-manager.", b);
  if (path === STOP_PREVIEW_PATH) {
    if (!isPid(b.pid)) return fail(BAD_REQUEST, "expected pid");
    const look = await lookProcess(b.pid, opts);
    return typeof look === "string" ? fail(CONFLICT, look) : Response.json(look, { headers: { "Cache-Control": "no-store" } });
  }
  const target = targetOf(b);
  if (!target) return refuse(BAD_REQUEST, "expected pid, startedAt, commandId and confirm: true", b);
  const result = await stopProcess(target, who, { ...opts, audit });
  return result.outcome === "refused" ? fail(CONFLICT, result.message) : Response.json(result);
}

/** The module; the process reads, signals and audit are injectable for tests. */
export function makeStopModule(opts: StopOpts = {}): ApiModule {
  const mine = (p: string) => trim(p) === STOP_PATH || trim(p) === STOP_PREVIEW_PATH;
  return {
    matches: mine,
    isWrite: (method, p) => method === "POST" && mine(p),
    read: async () => fail(405, "method not allowed"),
    write: (req, _db, p, session, port) => handle(req, trim(p), session, port, opts),
  };
}

export const stopModule: ApiModule = makeStopModule();
