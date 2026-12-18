import type { KillResult } from "../../server/machine.types.ts";
import type { ProcLook } from "../../machine/process.stop.ts";
import { sendJson } from "./api.write.ts";

const BASE = "/api/machine/stop";
const ANY = "*";
/** Reads the command line of one process (owner only); throws the server's reason when it can't be stopped here. */
export const previewStop = (pid: number) => sendJson<ProcLook>("POST", `${BASE}/preview`, { pid }, ANY);

/** Stops exactly the process the dialog showed; the server refuses it when its start time or command changed. */
export const stopOne = (look: ProcLook) => sendJson<KillResult>("POST", BASE, { pid: look.pid, startedAt: look.startedAt, commandId: look.commandId, confirm: true }, ANY);

/** Confirm text: names the pid, the command and when it started. */
export const stopProcessText = (look: ProcLook): string =>
  `Stop process ${look.pid}? Command: ${look.command}. Started ${look.startedAt.replace("T", " ").slice(0, 19)} UTC. It gets SIGTERM, then SIGKILL after 3 s. Unsaved work in it is lost. This can't be undone.`;
