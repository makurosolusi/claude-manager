import type { Database } from "bun:sqlite";
import { dirname } from "node:path";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { previewOf } from "./files.serve.mime.ts";
import { allowedRoots, resolveAllowed, type Root } from "./files.serve.roots.ts";
import { fail } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/files/reveal { path, action: "reveal" | "open" } -> { ok: true }
// Shows a file in the computer's file manager, or opens it in its default app. Only for the owner's page on this very computer
// (a tunnelled or paired device is refused: it would open things on a screen nobody is looking at), only inside the folders
// the serve route allows, and the command is an argument list, never a shell string.
// "open" runs the system opener, which would also run a script or an app bundle: it is for folders, documents, media and text only.

const REVEAL = "/api/files/reveal";
const FORBIDDEN = 403;
const BAD_REQUEST = 400;
const NOT_ALLOWED = 405;
const UNSUPPORTED = 501;
const BAD_GATEWAY = 502;
const ACTIONS = ["reveal", "open"] as const;
type Action = (typeof ACTIONS)[number];

/** Starts the command and resolves to its exit code; injectable for tests. */
export type RunCommand = (argv: string[]) => Promise<number>;

const run: RunCommand = async (argv) => {
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  return proc.exited;
};

/** The program and arguments for `action` on `real` (a canonical path) on `platform`, or null where there is none. */
export function openCommand(action: Action, real: string, dir: boolean, platform: string = process.platform): string[] | null {
  if (platform === "darwin") return action === "reveal" && !dir ? ["open", "-R", real] : ["open", real];
  if (platform === "linux") return ["xdg-open", action === "reveal" && !dir ? dirname(real) : real];
  if (platform === "win32") return action === "reveal" && !dir ? ["explorer.exe", `/select,${real}`] : ["explorer.exe", real];
  return null;
}

async function reveal(req: Request, db: Database, session: Parameters<ApiModule["write"]>[3], port: number, rootsOf: (db: Database) => Promise<Root[]>, start: RunCommand, platform: string): Promise<Response> {
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "Only the owner's page opens files on this computer.");
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
  if (!checked.ok) return checked.res;
  if (!isLocal(req, new URL(req.url), port)) return fail(FORBIDDEN, "Files open only on the computer that runs claude-manager.");
  const b = (checked.body ?? {}) as { path?: unknown; action?: unknown };
  if (typeof b.path !== "string") return fail(BAD_REQUEST, "path: expected a string");
  if (!ACTIONS.includes(b.action as Action)) return fail(BAD_REQUEST, `action: use ${ACTIONS.join(" or ")}`);
  const action = b.action as Action;
  const r = await resolveAllowed(b.path, await rootsOf(db), true);
  if (!r.ok) return fail(r.status, r.error);
  if (action === "open" && !r.dir && previewOf(r.real) === null) return fail(BAD_REQUEST, "action: this type of file is shown in its folder, not opened (it could be a program); use reveal");
  const argv = openCommand(action, r.real, r.dir, platform);
  if (!argv) return fail(UNSUPPORTED, `${action}: not supported on ${platform}`);
  try {
    const code = await start(argv);
    // Windows' explorer.exe exits 1 on success.
    if (code !== 0 && platform !== "win32") return fail(BAD_GATEWAY, `${argv[0]} exited with ${code}`);
  } catch (err) {
    return fail(BAD_GATEWAY, `${action} ${argv[0]}: ${(err as Error).message}`);
  }
  return Response.json({ ok: true });
}

/** The module; the folder list, the command runner and the platform are injectable for tests. */
export function makeRevealModule(rootsOf: (db: Database) => Promise<Root[]> = allowedRoots, start: RunCommand = run, platform: string = process.platform): ApiModule {
  return {
    matches: (p) => p.replace(/\/+$/, "") === REVEAL,
    isWrite: (method, p) => method === "POST" && p.replace(/\/+$/, "") === REVEAL,
    read: () => fail(NOT_ALLOWED, "method not allowed"),
    write: (req, db, _p, session, port) => reveal(req, db, session, port, rootsOf, start, platform),
  };
}

export const revealModule: ApiModule = makeRevealModule();
