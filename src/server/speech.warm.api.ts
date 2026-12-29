import { type Config, loadConfig } from "../config/config.store.ts";
import { LOCAL_BASE, localHere } from "../speech/local/local.here.ts";
import { type LocalFiles, localFiles, setOf } from "../speech/local/local.ready.ts";
import { ownLang } from "../speech/speech.own.lang.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { localOnly, ownerPlace } from "./telegram.api.guard.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/speech/warm : the owner is about to speak. Gets this computer ready to listen in his language while he does, and
// answers at once (SpeechWarm). Nobody waits for the engine here, so its failure is only a line in the log.

export const SPEECH_WARM_PATH = "/api/speech/warm";

/** warming: the engine starts and loads its model; fetching: the files come first; off: this computer doesn't listen in his language. */
export interface SpeechWarm { state: "warming" | "fetching" | "off" }

export interface SpeechWarmDeps {
  config(): Promise<Config>;
  files: LocalFiles;
  /** Resolves when the engine holds the model of `lang`. */
  warm(lang: string): Promise<void>;
  log(line: string): void;
}

async function warmEngine(language: string): Promise<void> {
  const { speechFetch } = await import("../speech/local/local.run.ts");
  const res = await speechFetch(`${LOCAL_BASE}/warm`, { method: "POST", body: JSON.stringify({ language }) });
  if (!res.ok) throw new Error(`the engine answered HTTP ${res.status}: ${await res.text()}`);
}

const REAL: SpeechWarmDeps = { config: loadConfig, files: localFiles, warm: warmEngine, log: (line) => console.error(line) };

/** The module, with everything outside it injectable for tests. */
export function makeSpeechWarmModule(d: SpeechWarmDeps = REAL): ApiModule {
  const isWarm = (method: string, p: string) => method === "POST" && trim(p) === SPEECH_WARM_PATH;

  async function start(): Promise<SpeechWarm["state"]> {
    if (!localHere()) return "off";
    const lang = ownLang(await d.config());
    if (!setOf("listen", lang)) return "off";
    if (!d.files.here("listen", lang)) {
      d.files.fetch("listen", lang, d.log);
      return "fetching";
    }
    d.warm(lang).catch((err: Error) => d.log(`speech: this computer was not made ready to listen: ${err.message}`));
    return "warming";
  }

  return {
    matches: (p) => trim(p) === SPEECH_WARM_PATH,
    isWrite: isWarm,
    read: async () => fail(STATUS.notFound, "not found"),
    async write(req, _db, pathname, session, port) {
      if (callerOfRequest(req)?.agent) return fail(STATUS.conflict, "Only the owner can do this: it gets this computer ready for the owner's voice.");
      if (!ownerPlace(req, port)) return localOnly();
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWarm(req.method, pathname) });
      if (!checked.ok) return checked.res;
      try {
        return Response.json({ state: await start() } satisfies SpeechWarm);
      } catch (err) {
        return errorResponse(err, `POST ${SPEECH_WARM_PATH}`);
      }
    },
  };
}

export const speechWarmModule: ApiModule = makeSpeechWarmModule();
