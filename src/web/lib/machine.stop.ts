import type { KillResult } from "../../server/machine.types.ts";
import type { ProcLook } from "../../machine/process.stop.ts";
import { sendJson } from "./api.write.ts";
import { words } from "../../lang/lang.ts";

const BASE = "/api/machine/stop";
const ANY = "*";
/** Reads the command line of one process (owner only); throws the server's reason when it can't be stopped here. */
export const previewStop = (pid: number) => sendJson<ProcLook>("POST", `${BASE}/preview`, { pid }, ANY);

/** Stops exactly the process the dialog showed; the server refuses it when its start time or command changed. */
export const stopOne = (look: ProcLook) => sendJson<KillResult>("POST", BASE, { pid: look.pid, startedAt: look.startedAt, commandId: look.commandId, confirm: true }, ANY);

const SAY = words(
  { confirm: (pid: number, command: string, started: string) => `Stop process ${pid}? Command: ${command}. Started ${started} UTC. It gets SIGTERM, then SIGKILL after 3 s. Unsaved work in it is lost. This can't be undone.` },
  { confirm: (pid, command, started) => `Hentikan proses ${pid}? Command: ${command}. Mulai ${started} UTC. Proses menerima SIGTERM, lalu SIGKILL setelah 3 detik. Pekerjaan yang belum disimpan di dalamnya hilang. Ini tidak bisa dibatalkan.` },
);

/** Confirm text: names the pid, the command and when it started. */
export const stopProcessText = (look: ProcLook): string => SAY().confirm(look.pid, look.command, look.startedAt.replace("T", " ").slice(0, 19));
