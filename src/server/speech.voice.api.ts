import { LOCAL_BASE, localHere } from "../speech/local/local.here.ts";
import { type LocalFiles, localFiles } from "../speech/local/local.ready.ts";
import { AUDIO_MAX_BYTES } from "../speech/speech.listen.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { localOnly, ownerPlace } from "./telegram.api.guard.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/speech/voice : raw audio in, the voice print of it out (SpeechVoicePrint). The page can do without one, so every
// fault is `{ print: null }` and at most a line in the log, which never holds the sound or the numbers. A model that is not
// here yet is fetched in the background; nobody waits for it.

export const SPEECH_VOICE_PATH = "/api/speech/voice";
/** The engine's ways to say the recording itself can't be used: nothing is wrong here. */
const UNUSABLE = [400, 413, 415];

/** `seconds`: how much speech the print was made of. */
export type SpeechVoicePrint = { print: number[]; seconds: number } | { print: null };

export interface SpeechVoiceDeps {
  files: LocalFiles;
  /** A call of the speech engine. */
  engine(url: string, init: RequestInit): Promise<Response>;
  log(line: string): void;
}

const REAL: SpeechVoiceDeps = {
  files: localFiles,
  engine: async (url, init) => (await import("../speech/local/local.run.ts")).speechFetch(url, init),
  log: (line) => console.error(line),
};

/** The module, with everything outside it injectable for tests. */
export function makeSpeechVoiceModule(d: SpeechVoiceDeps = REAL): ApiModule {
  const isVoice = (method: string, p: string) => method === "POST" && trim(p) === SPEECH_VOICE_PATH;

  async function printOf(audio: Uint8Array<ArrayBuffer>, mime: string, signal: AbortSignal): Promise<SpeechVoicePrint> {
    if (!localHere()) return { print: null };
    // One model for every language.
    if (!d.files.here("voice", "")) {
      d.files.fetch("voice", "", d.log);
      return { print: null };
    }
    const res = await d.engine(`${LOCAL_BASE}/voice`, { method: "POST", headers: { "content-type": mime }, body: audio, signal });
    if (UNUSABLE.includes(res.status)) return { print: null };
    if (!res.ok) throw new Error(`the engine answered HTTP ${res.status}`);
    const made = (await res.json().catch(() => {
      throw new Error("the engine's answer could not be read"); // the parser's message could quote the numbers
    })) as { print: number[]; seconds: number };
    return made.print.length ? { print: made.print, seconds: made.seconds } : { print: null };
  }

  return {
    matches: (p) => trim(p) === SPEECH_VOICE_PATH,
    isWrite: isVoice,
    read: async () => fail(STATUS.notFound, "not found"),
    async write(req, _db, pathname, session, port) {
      if (callerOfRequest(req)?.agent) return fail(STATUS.conflict, "Only the owner can do this: it is about the owner's voice.");
      if (!ownerPlace(req, port)) return localOnly();
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isVoice(req.method, pathname), raw: true, maxBytes: AUDIO_MAX_BYTES });
      if (!checked.ok) return checked.res;
      try {
        const audio = checked.body as Uint8Array<ArrayBuffer>;
        return Response.json(await printOf(audio, req.headers.get("content-type") ?? "", req.signal));
      } catch (err) {
        // A caller who hung up is no fault.
        if (!req.signal.aborted) d.log(`speech: a voice was not compared: ${(err as Error).message}`);
        return Response.json({ print: null } satisfies SpeechVoicePrint);
      }
    },
  };
}

export const speechVoiceModule: ApiModule = makeSpeechVoiceModule();
