import { readUsage, summariseUsage } from "../speech/speech.usage.ts";
import type { SpeechUsage, UsageRow } from "../speech/speech.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { filter } from "./dashboard.params.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";

// GET /api/usage/speech?since= : speech provider calls, seconds, characters and cost per provider (SpeechUsage). Read-only;
// the ledger holds no transcript, spoken text or key.

export const SPEECH_USAGE_PATH = "/api/usage/speech";

/** The module, with the ledger reader injectable for tests. */
export function makeSpeechUsageModule(rows: (sinceMs: number) => Promise<UsageRow[]> = (since) => readUsage(since)): ApiModule {
  return {
    matches: (p) => trim(p) === SPEECH_USAGE_PATH,
    isWrite: () => false,
    async read(_db, url) {
      try {
        return Response.json(summariseUsage(await rows(Date.parse(filter(url).since))) satisfies SpeechUsage);
      } catch (err) {
        return errorResponse(err, `GET ${SPEECH_USAGE_PATH}`);
      }
    },
    write: async () => fail(STATUS.notFound, "Speech usage is read-only."),
  };
}

export const speechUsageModule: ApiModule = makeSpeechUsageModule();
