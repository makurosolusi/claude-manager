import type { AgentFilePlan } from "../../agentfile/agentfile.install.ts";
import { ApiWriteError, getSession, loadSession, sendJson } from "./api.write.ts";

// The page's side of /api/agent-file/install and /api/agents/:name/export.

/** What the server sends of a plan (never the bytes it holds): see `planView` in src/server/agentfile.api.ts. */
export type PlanView = Pick<AgentFilePlan, "kind" | "name" | "signed" | "message" | "hint" | "preview" | "needsSkills">;

/** What an install changed, as the server answers it. */
export interface InstallResult { name: string; kind: PlanView["kind"]; applied: number; etag: string; backed_up: boolean; skill_backup?: string }

/** The knobs of an install, as the dialog collects them. */
export interface InstallChoice {
  divisions?: string[]; acceptCode?: true; action?: "keep" | "take"; acceptNewTools?: true; acceptCodeChange?: true; allowDowngrade?: true;
}

const INSTALL = "/api/agent-file/install";
/** Header the export route puts its note in (URL-encoded). */
const NOTE_HEADER = "x-agent-note";

/** Parses and classifies `text` on the server; nothing is installed. */
export const previewAgentFile = async (text: string, etag: string): Promise<PlanView> =>
  (await sendJson<{ plan: PlanView }>("POST", INSTALL, { text, dryRun: true }, etag)).plan;

/** Installs `text`; `etag` is the config etag the owner saw. */
export const installAgentFile = (text: string, choice: InstallChoice, etag: string): Promise<InstallResult> =>
  sendJson<InstallResult>("POST", INSTALL, { text, ...choice }, etag);

/** Saves a Blob through the browser under `filename`; octet-stream keeps browsers from adding `.json`. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Downloads `<name>.agent`; resolves with the server's note (e.g. "your edits are left out") when there is one. */
export async function exportAgentFile(name: string): Promise<{ note?: string }> {
  const path = `/api/agents/${encodeURIComponent(name)}/export`;
  const token = (getSession() ?? (await loadSession())).token;
  const res = await fetch(path, { cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw new ApiWriteError("GET", path, res.status, err?.error ?? res.statusText, err?.code);
  }
  saveBlob(new Blob([await res.arrayBuffer()], { type: "application/octet-stream" }), `${name}.agent`);
  const note = res.headers.get(NOTE_HEADER);
  return note ? { note: decodeURIComponent(note) } : {};
}
