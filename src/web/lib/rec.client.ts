// The recording routes (/api/recordings, notes.rec.types.ts), and the words for a price.
import type {
  RecAction, RecActive, RecActiveResult, RecDetail, RecDropResult, RecErrorCode, RecFixBody, RecFixResult, RecPartQuery, RecPartResult, RecPrice, RecRetryBody, RecStartBody, RecStateResult,
} from "../../notes/notes.rec.types.ts";
import { withQuery } from "./api.client.ts";
import { getSession, loadSession } from "./api.write.ts";
import { words } from "../../lang/lang.ts";
import { fmtUsd } from "./format.ts";
import { ANY_VERSION } from "./notes.client.ts";
import { apiJson, FilesError } from "./workspace.files.ts";

export const REC_PATH = "/api/recordings";
/** A part that got no answer for this long is sent again (the host ignores a repeat). */
const PART_TIMEOUT_MS = 30_000;
const FORBIDDEN = 403;
const CONFLICT = 409;

const of = (note: string) => `${REC_PATH}/${encodeURIComponent(note)}`;
const write = <T>(method: "POST" | "DELETE", path: string, json: unknown = {}) => apiJson<T>(method, path, { json, headers: { "If-Match": ANY_VERSION } });

export const activeRecording = () => apiJson<RecActiveResult>("GET", `${REC_PATH}/active`);
export const startRecording = (body: RecStartBody) => write<RecActive>("POST", REC_PATH, body);
export const recordingState = (note: string, action: RecAction) => write<RecStateResult>("POST", `${of(note)}/state`, { action });
export const recordingOf = (note: string) => apiJson<RecDetail>("GET", of(note));
export const retryRecording = (note: string, body: RecRetryBody) => write<RecStateResult>("POST", `${of(note)}/retry`, body);
/** Corrects the text of segment `n`; `text` null takes the correction back. */
export const fixLine = (note: string, n: number, text: string | null) => write<RecFixResult>("POST", `${of(note)}/fix`, { n, text } satisfies RecFixBody);
export const deleteAudio = (note: string) => write<RecDropResult>("DELETE", `${of(note)}/audio`);

/** True when a call was refused with this recording code. */
export const isRecCode = (e: unknown, code: RecErrorCode): boolean => (e as { code?: unknown } | null)?.code === code;

/** One raw request with the session token; a 403 about the token loads the session again and tries once more. */
async function raw(method: string, url: string, init: { body?: Blob; type?: string } = {}): Promise<Response> {
  const once = async () => {
    const token = (getSession() ?? (await loadSession())).token;
    return fetch(url, {
      method, body: init.body, signal: AbortSignal.timeout(PART_TIMEOUT_MS), cache: "no-store",
      headers: { "If-Match": ANY_VERSION, ...(token ? { "X-CM-Token": token } : {}), ...(init.type ? { "Content-Type": init.type } : {}) },
    });
  };
  try {
    const res = await once();
    if (res.status !== FORBIDDEN || !/token/i.test(await res.clone().text())) return res;
    await loadSession();
    return await once();
  } catch (cause) {
    throw new FilesError(method, url, 0, "The dashboard did not answer", "network", { cause: String(cause) });
  }
}

async function refusal(method: string, url: string, res: Response, body: Record<string, unknown> | null): Promise<FilesError> {
  return new FilesError(method, url, res.status, typeof body?.error === "string" ? body.error : res.statusText || `error ${res.status}`, typeof body?.code === "string" ? body.code : undefined, body ?? {});
}

/** Sends one part. A 409 with `why` is an answer (RecPartRefused); every other failure throws: send the part again later. */
export async function sendPart(note: string, q: RecPartQuery, mime: string, audio: Blob): Promise<RecPartResult> {
  const url = withQuery(`${of(note)}/parts`, { ...q });
  const res = await raw("POST", url, { body: audio, type: mime });
  const body = (await res.json().catch(() => null)) as (RecPartResult & Record<string, unknown>) | null;
  if (body && ((res.ok && body.ok === true) || (res.status === CONFLICT && body.ok === false && typeof body.why === "string"))) return body;
  throw await refusal("POST", url, res, body);
}

/** The audio of segment `n`, for a blob URL. */
export async function segmentBlob(note: string, n: number): Promise<Blob> {
  const url = `${of(note)}/audio/${n}`;
  const res = await raw("GET", url);
  if (!res.ok) throw await refusal("GET", url, res, (await res.json().catch(() => null)) as Record<string, unknown> | null);
  return res.blob();
}

/** What writing the text costs, before it is written. Null: no provider has a key. */
export function priceLine(p: RecPrice | null): string | null {
  if (!p) return null;
  return p.usdPerHour === null ? PRICE_SAY().unknown(p.provider) : PRICE_SAY().perHour(fmtUsd(p.usdPerHour), p.provider);
}
const PRICE_SAY = words(
  { unknown: (provider: string) => `The text is written with ${provider}, cost unknown.`, perHour: (usd: string, provider: string) => `Text costs about ${usd} per hour with ${provider}.` },
  { unknown: (provider) => `Teks ditulis dengan ${provider}, biayanya tidak diketahui.`, perHour: (usd, provider) => `Teks berbiaya sekitar ${usd} per jam dengan ${provider}.` },
);
