import { basename, isAbsolute, relative, sep } from "node:path";
import { HostDownError, hostCall } from "../host/host.client.ts";
import { realOr } from "../host/host.sleep.ts";
import type { HostCall, ManagerRecord } from "../host/host.types.ts";

// `sleep on` tells the owner which host sessions are already running: Claude Code fixes a session's permission mode at
// start, so they keep the mode they have until restarted (the host denies their prompts while asleep meanwhile).

type Call = (req: HostCall) => Promise<unknown>;
const GONE = new Set<ManagerRecord["status"]>(["suspended", "exited"]);

const inside = (dir: string, root: string) => {
  const rel = relative(root, dir);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** The lines naming the running managers of `projectDir` and their permission mode; none when there are none. Pure. */
export function runningSessionLines(managers: readonly ManagerRecord[], projectDir: string, resolve: (dir: string) => string = (d) => realOr(d)): string[] {
  const live = managers.filter((m) => !GONE.has(m.status) && inside(resolve(m.cwd), projectDir));
  if (!live.length) return [];
  return [
    `${live.length} manager session${live.length === 1 ? " is" : "s are"} already running and keep${live.length === 1 ? "s" : ""} the permission mode they started with until restarted; the host denies their prompts while you sleep:`,
    ...live.map((m) => `  ${m.name ?? basename(m.cwd)} (${m.id.slice(0, 8)}): ${m.permissionMode ?? "preset default"}`),
  ];
}

/** Best effort: nothing when the host is down (it is never started here); any other failure is one warning line, never an error. */
export async function runningSessionNote(projectDir: string, call: Call = (req) => hostCall(req)): Promise<string[]> {
  try {
    const { managers } = (await call({ verb: "list", args: {} })) as { managers: ManagerRecord[] };
    return runningSessionLines(managers, projectDir);
  } catch (err) {
    if (err instanceof HostDownError) return [];
    console.warn(`sleep: could not list the running manager sessions: ${(err as Error).message}`);
    return [];
  }
}
