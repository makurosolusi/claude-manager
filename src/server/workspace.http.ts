import { CliError, REASON_STATUS } from "../cli.error.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { hostDownResponse } from "./host.down.ts";
import { FileError } from "./workspace.files.ts";

// Shared HTTP plumbing of the Workspace file and changes APIs: error mapping and the best-effort Undo marks.

const HTTP_SERVER_ERROR = 500;

/** Sends one verb to the host; injectable so tests need no socket. */
export type HostCaller = (req: HostCall) => Promise<unknown>;
export const defaultCaller: HostCaller = (req) => hostCall(req);

export const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => Response.json({ error, ...extra }, { status });

/** The answer for an error thrown by the file service, path confinement or a host call; anything else is logged and becomes a 500. */
export function errorResponse(err: unknown, what: string): Response {
  if (err instanceof FileError) return fail(err.status, err.message, { ...(err.code ? { code: err.code } : {}), ...err.extra });
  if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message, err.code ? { code: err.code } : {});
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return fail(err.status, err.message, err.code ? { code: err.code } : {});
  console.error(`workspace: ${what}: ${(err as Error).message}`);
  return fail(HTTP_SERVER_ERROR, `${what}: ${(err as Error).message}`);
}

/** `changes.mark`; false when the host is down or refuses (decision 1: a save is never blocked by Undo). */
async function mark(call: HostCaller, cwd: string, id: string, phase: "before" | "after", label: string): Promise<boolean> {
  try {
    const r = (await call({ verb: "changes.mark", args: { cwd, id, phase, label } })) as { tracked?: boolean } | undefined;
    return r?.tracked === true;
  } catch (err) {
    if (!(err instanceof HostDownError)) console.warn(`workspace: changes.mark ${phase} for ${id} failed: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Runs `fn` between a `before` and an `after` mark. The host caps the before-snapshot (a slow one means untracked), and the
 * after mark is not awaited (in `finally`, so a failed write is still closed): the entry shows in Changes when its snapshot
 * ends, and a save never waits for `git add` over a big tree. `tracked` is whether the before mark held.
 */
export async function withMarks<T>(call: HostCaller, cwd: string, label: string, fn: () => T | Promise<T>): Promise<{ value: T; tracked: boolean }> {
  const id = crypto.randomUUID();
  const before = await mark(call, cwd, id, "before", label);
  try {
    return { value: await fn(), tracked: before };
  } finally {
    void mark(call, cwd, id, "after", label);
  }
}
