import { words } from "../../lang/lang.ts";
import type { WorkCounts, WorkItem, WorkResponse, WorkStep, WorkStepsResponse } from "../../work/work.types.ts";
import { getJson } from "./api.client.ts";

export const WORK_API = "/api/work";
export const fetchWork = (before?: string): Promise<WorkResponse> => getJson<WorkResponse>(WORK_API, { before });

/** `callName`: what the owner calls the row's manager; unset for one he gave no name. */
export type WorkRowItem = Extract<WorkItem, { kind: "work" }> & { callName?: string };
export const fetchSteps = (row: WorkRowItem, before?: string): Promise<WorkStepsResponse> =>
  getJson<WorkStepsResponse>(`${WORK_API}/steps`, { session: row.sessionId, agent: row.agentId, day: row.day, before });

const COUNTS = words(
  {
    commands: (n: number) => `${n} ${n === 1 ? "command" : "commands"}`, files: (n: number) => `${n} file ${n === 1 ? "action" : "actions"}`,
    web: (n: number) => `${n} web`, helpers: (n: number) => `${n} ${n === 1 ? "helper" : "helpers"} started`, other: (n: number) => `${n} other`,
    none: "No tools used",
  },
  {
    commands: (n) => `${n} perintah`, files: (n) => `${n} aksi file`, web: (n) => `${n} web`, helpers: (n) => `${n} pembantu dijalankan`, other: (n) => `${n} lainnya`,
    none: "Tidak memakai alat",
  },
);

/** "12 commands, 5 file actions, 2 web"; kinds with no call are left out. */
export function countsLine(c: WorkCounts): string {
  const say = COUNTS();
  const parts = (["commands", "files", "web", "helpers", "other"] as const).flatMap((k) => (c[k] ? [say[k](c[k])] : []));
  return parts.length ? parts.join(", ") : say.none;
}

const TOOLS = words(
  {
    command: "Ran a command", read: "Read a file", write: "Wrote a file", edit: "Changed a file", search: "Searched files", page: "Opened a web page",
    webSearch: "Searched the web", helper: "Started a helper", used: (name: string) => `Used ${name}`,
  },
  {
    command: "Menjalankan perintah", read: "Membaca file", write: "Menulis file", edit: "Mengubah file", search: "Mencari di file", page: "Membuka halaman web",
    webSearch: "Mencari di web", helper: "Menjalankan pembantu", used: (name) => `Memakai ${name}`,
  },
);

/** A step's tool in plain words; an add-on tool is named by its own words, without the server prefix. */
export function stepLabel(step: Pick<WorkStep, "tool">): string {
  const say = TOOLS();
  const known: Record<string, string> = {
    Bash: say.command, PowerShell: say.command, Monitor: say.command, Read: say.read, Write: say.write, Edit: say.edit, MultiEdit: say.edit,
    NotebookEdit: say.edit, Grep: say.search, Glob: say.search, WebFetch: say.page, WebSearch: say.webSearch, Agent: say.helper, Task: say.helper,
  };
  return known[step.tool] ?? say.used(step.tool.replace(/^mcp__/, "").replace(/_+/g, " ").trim());
}
