import {
  FILE_NAME_HEADER, PAGE_DEFAULT, type ChatAnswer, type ChatListAnswer, type ChatPatch, type ChatPatchAnswer, type DeleteAnswer, type PeopleError,
  type ReadAnswer, type SendAnswer, type SendBody, type SettingsAnswer, type SettingsPatch, type UploadAnswer,
} from "../../people/people.types.ts";
import { getSession, loadSession } from "./api.write.ts";
import { whileUploading } from "./uploads.busy.ts";
import { apiJson, FilesError } from "./workspace.files.ts";

// The page's calls to /api/people-chat. Every one carries the page token, reads too. A failure is a FilesError with the server's
// sentence and code; status 0 means this computer's own dashboard did not answer.

export const PEOPLE_PATH = "/api/people-chat";
const chat = (device: string, rest = ""): string => `${PEOPLE_PATH}/${encodeURIComponent(device)}${rest}`;
const WRITE = { "If-Match": "*" };

/** What the store needs from the server (tests pass their own). */
export interface PeopleApi {
  list(): Promise<ChatListAnswer>;
  open(device: string, page?: { before?: number; limit?: number }): Promise<ChatAnswer>;
  send(device: string, body: SendBody): Promise<SendAnswer>;
  read(device: string, upTo: number): Promise<ReadAnswer>;
  patch(device: string, patch: ChatPatch): Promise<ChatPatchAnswer>;
  settings(patch: SettingsPatch): Promise<SettingsAnswer>;
  removeChat(device: string): Promise<DeleteAnswer>;
  removeMessage(device: string, id: string, mine: boolean, both: boolean): Promise<DeleteAnswer>;
  /** `onProgress`: 0 to 1. */
  upload(file: Blob, name: string, onProgress: (part: number) => void): Promise<UploadAnswer>;
  file(id: string): Promise<Blob>;
}

const token = async (): Promise<string> => (getSession() ?? (await loadSession())).token ?? "";

/** Raw bytes with progress, which fetch cannot report. */
async function upload(file: Blob, name: string, onProgress: (part: number) => void): Promise<UploadAnswer> {
  const url = `${PEOPLE_PATH}/files`;
  const pass = await token();
  return whileUploading(new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("X-CM-Token", pass);
    xhr.setRequestHeader("If-Match", "*");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader(FILE_NAME_HEADER, encodeURIComponent(name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new FilesError("POST", url, 0, "The dashboard did not answer", "network"));
    xhr.onload = () => {
      let body: Partial<UploadAnswer & PeopleError> = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON (a proxy's page): the status below says enough */ }
      if (xhr.status >= 200 && xhr.status < 300 && body.file) resolve({ file: body.file });
      else reject(new FilesError("POST", url, xhr.status, body.error ?? `The dashboard answered ${xhr.status}`, body.code));
    };
    xhr.send(file);
  }));
}

/** A file's bytes; read with the token, so it is not a plain link anybody on this computer could open. */
async function file(id: string): Promise<Blob> {
  const url = `${PEOPLE_PATH}/files/${encodeURIComponent(id)}`;
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", headers: { "X-CM-Token": await token() } });
  } catch (cause) {
    throw new FilesError("GET", url, 0, "The dashboard did not answer", "network", { cause: String(cause) });
  }
  if (res.ok) return res.blob();
  const err = (await res.json().catch(() => ({}))) as Partial<PeopleError>;
  throw new FilesError("GET", url, res.status, err.error ?? `The dashboard answered ${res.status}`, err.code);
}

export const peopleApi: PeopleApi = {
  list: () => apiJson("GET", PEOPLE_PATH),
  open: (device, { before, limit = PAGE_DEFAULT } = {}) => apiJson("GET", chat(device, `?limit=${limit}${before === undefined ? "" : `&before=${before}`}`)),
  send: (device, json) => apiJson("POST", chat(device, "/send"), { json, headers: WRITE }),
  read: (device, upTo) => apiJson("POST", chat(device, "/read"), { json: { upTo }, headers: WRITE }),
  patch: (device, json) => apiJson("PATCH", chat(device), { json, headers: WRITE }),
  settings: (json) => apiJson("PATCH", `${PEOPLE_PATH}/settings`, { json, headers: WRITE }),
  removeChat: (device) => apiJson("DELETE", chat(device), { headers: WRITE }),
  removeMessage: (device, id, mine, both) => apiJson("DELETE", chat(device, `/messages/${encodeURIComponent(id)}?mine=${mine ? 1 : 0}&both=${both ? 1 : 0}`), { headers: WRITE }),
  upload,
  file,
};

/** What keeps the chat from showing: privacy mode, no answer from this computer's own dashboard, or the server's sentence. */
export type Trouble = { kind: "privacy" } | { kind: "offline" } | { kind: "error"; text: string };

export function troubleOf(e: unknown): Trouble {
  if (e instanceof FilesError) {
    if (e.code === "privacy") return { kind: "privacy" };
    return e.status === 0 ? { kind: "offline" } : { kind: "error", text: e.serverMessage };
  }
  // The session call fails with fetch's own TypeError when the dashboard is gone.
  return e instanceof TypeError ? { kind: "offline" } : { kind: "error", text: e instanceof Error ? e.message : String(e) };
}
