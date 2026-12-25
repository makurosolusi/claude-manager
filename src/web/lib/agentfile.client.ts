import type { AgentFilePlan } from "../../agentfile/agentfile.install.ts";
import { toFailure, type Notice } from "./agent.write.ts";
import { hasNativeBridge, revealInFinder, saveAgentFile } from "./native.bridge.ts";
import { ApiWriteError, getSession, loadSession, sendJson } from "./api.write.ts";
import { words } from "../../lang/lang.ts";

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

/** What an app older than the dashboard answers to a message it does not know. */
const OLD_APP = "unsupported message";
const SAY = words(
  {
    oldApp: "This version of the app can't save files. Update claude-manager (app menu > Check for Updates…) or export from a browser.",
    notSaved: (file: string, why: string) => `could not save ${file}: ${why}`,
    saved: (file: string, where: string) => `Saved ${file} to ${where}.`,
    downloaded: (file: string) => `Downloaded ${file} to your browser's Downloads folder.`,
    show: "Show in Finder",
    notShown: (file: string, why: string) => `Could not show ${file} in Finder: ${why}`,
  },
  {
    oldApp: "Versi aplikasi ini belum bisa menyimpan file. Perbarui claude-manager (menu aplikasi > Check for Updates…) atau ekspor lewat browser.",
    notSaved: (file, why) => `${file} gagal disimpan: ${why}`,
    saved: (file, where) => `${file} disimpan di ${where}.`,
    downloaded: (file) => `${file} di-download ke folder Downloads browser Anda.`,
    show: "Tampilkan di Finder",
    notShown: (file, why) => `${file} tidak bisa ditampilkan di Finder: ${why}`,
  },
);

/** Where an export went: the app's Save panel (`path`, `shown` with ~), a cancelled panel, or the browser's Downloads folder. */
export type ExportWhere = { path: string; shown: string } | { cancelled: true } | { downloaded: true };

/** Exports `<name>.agent`: through the app's Save panel inside the app, else as a browser download; resolves with where it went and the server's note when there is one. */
export async function exportAgentFile(name: string): Promise<{ where: ExportWhere; note?: string }> {
  const path = `/api/agents/${encodeURIComponent(name)}/export`;
  const token = (getSession() ?? (await loadSession())).token;
  const res = await fetch(path, { cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw new ApiWriteError("GET", path, res.status, err?.error ?? res.statusText, err?.code);
  }
  const buf = await res.arrayBuffer();
  let where: ExportWhere;
  if (hasNativeBridge()) {
    where = await saveAgentFile(name, new TextDecoder().decode(buf)).catch((err: unknown) => {
      const reason = (err as Error)?.message ?? String(err);
      throw new Error(reason.includes(OLD_APP) ? SAY().oldApp : SAY().notSaved(`${name}.agent`, reason), { cause: err });
    });
  } else {
    saveBlob(new Blob([buf], { type: "application/octet-stream" }), `${name}.agent`);
    where = { downloaded: true };
  }
  const note = res.headers.get(NOTE_HEADER);
  return note ? { where, note: decodeURIComponent(note) } : { where };
}

/** The notice for an export: where the file went (with Show in Finder in the app), none when the Save panel was cancelled. */
export function exportNotice(name: string, r: { where: ExportWhere; note?: string }, onNotice: (n: Notice) => void): Notice | null {
  const { where, note } = r;
  if ("cancelled" in where) return null;
  const file = `${name}.agent`;
  const text = "path" in where ? SAY().saved(file, where.shown) : SAY().downloaded(file);
  return {
    tone: note ? "info" : "success",
    text: note ? `${text} ${note}` : text,
    ...("path" in where && { action: { label: SAY().show, run: () => void revealInFinder(where.path).catch((err: unknown) => onNotice({ tone: "danger", text: SAY().notShown(file, (err as Error)?.message ?? String(err)) })) } }),
  };
}

/** Runs an export and reports it: no notice when cancelled, a danger notice on failure. */
export async function runExport(name: string, onNotice: (n: Notice) => void): Promise<void> {
  try {
    const notice = exportNotice(name, await exportAgentFile(name), onNotice);
    if (notice) onNotice(notice);
  } catch (err) {
    onNotice({ tone: "danger", text: toFailure(err).text });
  }
}
