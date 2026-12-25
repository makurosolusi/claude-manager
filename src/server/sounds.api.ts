import { extname } from "node:path";
import { CliError } from "../cli.error.ts";
import { safeStat } from "../host/fs.safe.ts";
import { aiffToWav } from "../sounds/sounds.aiff.ts";
import { adoptLegacy } from "../sounds/sounds.legacy.ts";
import { resolveSound, saveSound } from "../sounds/sounds.catalog.ts";
import { previewSound, type PreviewOpts } from "../sounds/sounds.preview.ts";
import { setEventSound, setVolume } from "../sounds/sounds.store.ts";
import { isSoundEvent, MAX_SOUND_BYTES, SOUND_EVENTS, SOUND_ID_RE } from "../sounds/sounds.types.ts";
import { soundsView } from "../sounds/sounds.view.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// GET/PUT /api/sounds, POST /api/sounds/{test,upload,adopt}. Sounds play on the computer that runs this server.
// PUT { event, sound: id|null } or { volume }; test { event } or { sound }; upload is multipart with a `file` part.
// GET /api/sounds/file?id= gives a catalog sound's bytes, for a dashboard page on another device (AIFF is sent as WAV).

export const SOUNDS_PATH = "/api/sounds";
const TEST_PATH = `${SOUNDS_PATH}/test`;
const UPLOAD_PATH = `${SOUNDS_PATH}/upload`;
const ADOPT_PATH = `${SOUNDS_PATH}/adopt`;
const FILE_PATH = `${SOUNDS_PATH}/file`;
/** A sound's bytes may change under the same id (a re-upload), so the browser keeps them only for a short while. */
const FILE_MAX_AGE_S = 300;
const TOO_LARGE = 413;
const UNAVAILABLE = 503;
const FILE_TYPES: Record<string, string> = { ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aiff": "audio/aiff", ".aif": "audio/aiff", ".oga": "audio/ogg", ".ogg": "audio/ogg" };
/** Room for the multipart envelope around a sound of the largest size. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export type SoundsApiDeps = PreviewOpts & { settingsPath?: string };

/** Saves the `file` part of a multipart body (already read, size-capped by the guard); returns the sound id. */
async function upload(type: string, bytes: Uint8Array): Promise<string> {
  if (!type.toLowerCase().startsWith("multipart/form-data")) throw new CliError("upload: content-type must be multipart/form-data");
  let file: unknown;
  try {
    file = (await new Request("http://upload.invalid/", { method: "POST", headers: { "content-type": type }, body: new Blob([new Uint8Array(bytes)]) }).formData()).get("file");
  } catch (err) {
    throw new CliError(`upload: not valid multipart data (${(err as Error).name})`);
  }
  if (!(file instanceof File)) throw new CliError('upload: expected a "file" part');
  return saveSound(file.name, new Uint8Array(await file.arrayBuffer()));
}

/** The bytes of one catalog sound. The id never becomes a path by itself: `resolveSound` looks it up in its own folder. */
async function soundFile(id: string, deps: SoundsApiDeps): Promise<Response> {
  if (!SOUND_ID_RE.test(id)) return fail(STATUS.badRequest, "id: expected a sound id");
  const path = resolveSound(id, deps);
  if (!path) return fail(STATUS.notFound, "no such sound");
  const info = await safeStat(path);
  if (!info.ok) return info.reason === "missing" ? fail(STATUS.notFound, "no such sound") : fail(UNAVAILABLE, `the sound cannot be read right now (${info.reason})`);
  if (info.value.size > MAX_SOUND_BYTES) return fail(TOO_LARGE, "the sound is too large");
  const ext = extname(path).toLowerCase();
  const raw = await Bun.file(path).bytes();
  const wav = ext === ".aiff" || ext === ".aif" ? aiffToWav(raw) : null; // unreadable AIFF goes as it is: the page falls back
  return new Response(new Uint8Array(wav ?? raw), {
    headers: { "Content-Type": wav ? "audio/wav" : FILE_TYPES[ext] ?? "application/octet-stream", "X-Content-Type-Options": "nosniff", "Cache-Control": `private, max-age=${FILE_MAX_AGE_S}` },
  });
}

export function makeSoundsModule(deps: SoundsApiDeps = {}): ApiModule {
  const isWrite = (m: string, p: string) => {
    const path = trim(p);
    return (m === "PUT" && path === SOUNDS_PATH) || (m === "POST" && [TEST_PATH, UPLOAD_PATH, ADOPT_PATH].includes(path));
  };
  const view = () => soundsView(deps);
  return {
    matches: (p) => [SOUNDS_PATH, TEST_PATH, UPLOAD_PATH, ADOPT_PATH, FILE_PATH].includes(trim(p)),
    isWrite,
    read: (_db, url) => {
      if (trim(url.pathname) === FILE_PATH) return soundFile(url.searchParams.get("id") ?? "", deps).catch((err) => errorResponse(err, `GET ${FILE_PATH}`));
      if (trim(url.pathname) !== SOUNDS_PATH) return undefined;
      return view().then((v) => Response.json(v, { headers: { "Cache-Control": "no-store" } }), (err) => errorResponse(err, `GET ${SOUNDS_PATH}`));
    },
    async write(req, _db, pathname, session, port) {
      const path = trim(pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname), ...(path === UPLOAD_PATH ? { raw: true, maxBytes: MAX_SOUND_BYTES + MULTIPART_OVERHEAD_BYTES } : {}) });
      if (!checked.ok) return checked.res;
      try {
        if (path === UPLOAD_PATH) {
          const id = await upload(req.headers.get("content-type") ?? "", checked.body as Uint8Array);
          return Response.json({ id }, { status: 201 });
        }
        if (path === ADOPT_PATH) return Response.json(await adoptLegacy(deps));
        if (!isObj(checked.body)) return fail(STATUS.badRequest, "body must be a JSON object");
        const body = checked.body;
        if (path === TEST_PATH) return Response.json(await previewSound(body, deps));
        if ("volume" in body) {
          await setVolume(body.volume);
        } else {
          if (!isSoundEvent(body.event)) return fail(STATUS.badRequest, `event: expected ${SOUND_EVENTS.join(", ")}`);
          if (body.sound !== null && typeof body.sound !== "string") return fail(STATUS.badRequest, "sound: expected a sound id or null");
          await setEventSound(body.event, body.sound, deps);
        }
        return Response.json(await view());
      } catch (err) {
        return errorResponse(err, `${req.method} ${path}`);
      }
    },
  };
}

export const soundsModule: ApiModule = makeSoundsModule();
