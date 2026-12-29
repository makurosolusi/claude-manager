import { type Config, loadConfig } from "../config/config.store.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import { SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { providerKey } from "../speech/speech.keys.ts";
import { isLiveProvider, type LiveProviderId } from "../speech/speech.line.ts";
import { SETTINGS_PLACE } from "../speech/speech.listen.ts";
import { liveUse } from "../speech/speech.live.meter.ts";
import { accessOf, listModels, type ModelsDeps } from "../speech/speech.models.fetch.ts";
import { isRealtimeVoice, REALTIME_MODEL, REALTIME_VOICES, realtimeModel, type RealtimeVoice } from "../speech/speech.openai.ts";
import { capWhy } from "../speech/speech.live.ts";
import { createReader, type Reader, ReaderError, type ReaderLimits, type Reading } from "../speech/speech.reader.ts";
import { READ_MAX_CHARS, TRIAL_SENTENCES, type TrialLine, type TrialRead, type TrialSpoken } from "../speech/speech.reader.trial.ts";
import type { UsageRow } from "../speech/speech.types.ts";
import { appendUsage, readUsage } from "../speech/speech.usage.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { isObject } from "./speech.api.ts";
import { TRY_GAP_MS } from "./speech.models.api.ts";
import { ownerPlace } from "./telegram.api.guard.ts";
import { checkWrite } from "./write.guard.ts";

// Settings › Voice › step 2 Try › Realtime: the owner's trial of OpenAI's realtime voice as a checked reader. It changes nothing
// that is in use. Owner only, from this computer or his own ssh tunnel; an agent gets 409 and another machine 403 before any body
// is read. Paid: one run at a time, TRY_GAP_MS apart, never over speech.monthlyCapUsd, usage rows marked `try`. `provider`: "openai"
// (default) or "server" (Custom), which reads with the realtime model its server lists, counted at OpenAI's price.
//   POST /api/speech/try/realtime        { voice, text ≤ READ_MAX_CHARS, provider? } -> TrialSpoken | 400 | 422 { error, code } | 429
//   POST /api/speech/try/realtime/check  { voice, provider? } -> TRIAL_SENTENCES one after another, a TrialLine of JSON per line as each is
//        read, then `end`. Closing the request stops it: the sentence being read is cancelled and paid as far as it came.

const ONE_PATH = "/api/speech/try/realtime";
const CHECK_PATH = "/api/speech/try/realtime/check";
const UNPROCESSABLE = 422;
const FORBIDDEN = 403;
const BUSY = "One try at a time.";
const AGENT_REFUSED = "Only the owner can do this: it uses the owner's key and costs money. Ask them.";
const localOnly = () => Response.json({ error: "The realtime voice can only be tried on the computer running claude-manager.", code: "local-only" }, { status: FORBIDDEN });
const notRun = (error: string, code: string) => Response.json({ error, code }, { status: UNPROCESSABLE });
const sentence = (why: string): string => `${why.charAt(0).toUpperCase()}${why.slice(1)}.`;

export interface SpeechRealtimeDeps {
  config: () => Promise<Config>;
  key: (id: LiveProviderId, c: Config) => Promise<string | null>;
  rows: () => Promise<UsageRow[]>;
  usage: (row: UsageRow) => Promise<void>;
  /** The provider's address instead of the saved one (tests: a local fake). */
  base?: string;
  limits?: Partial<ReaderLimits>;
  now: () => number;
}
const DEPS: SpeechRealtimeDeps = { config: loadConfig, key: (id, c) => providerKey(id, c, readVaultValue), rows: () => readUsage(0), usage: (row) => appendUsage(row), now: Date.now };

const resultOf = (text: string, r: Reading): TrialRead => ({ text, transcript: r.transcript, same: r.same, fault: r.fault, ms: r.ms, usd: r.usd });

export function makeSpeechRealtimeModule(over: Partial<SpeechRealtimeDeps> = {}): ApiModule {
  const d: SpeechRealtimeDeps = { ...DEPS, ...over };
  const use = async () => {
    const [c, rows] = await Promise.all([d.config(), d.rows()]);
    return liveUse(rows, c, d.now());
  };

  /** A reader with the owner's key, or the answer why there is none. */
  async function readerFor(provider: LiveProviderId, voice: RealtimeVoice): Promise<Reader | Response> {
    const { name } = SPEECH_PROVIDERS[provider];
    const config = await d.config();
    const at: ModelsDeps = { config, key: () => d.key(provider, config), ...(d.base ? { base: { [provider]: d.base } } : {}) };
    const { base, key } = await accessOf(provider, at);
    if (!base) return notRun(`${name} has no usable address. Fix it in ${SETTINGS_PLACE}.`, "no-address");
    if (!key) return notRun(`${name} has no key yet. Add one in ${SETTINGS_PLACE}.`, "no-key");
    const u = await use();
    if (u.reached) return notRun(`Not started: ${capWhy(u.capUsd)}.`, "cap");
    let model = REALTIME_MODEL;
    if (provider === "server") {
      const { models, list } = await listModels(provider, "all", at);
      const theirs = realtimeModel(models)?.id;
      if (!theirs) return notRun(list.state === "failed" ? `Your server's models could not be read (${list.why}).` : "Your server lists no realtime model that can be tried here.", "no-model");
      model = theirs;
    }
    return createReader({ provider, model, base, key, voice, use, write: (row) => d.usage({ ...row, try: true }), now: d.now, limits: d.limits });
  }

  async function readOne(reader: Reader, text: string, signal: AbortSignal): Promise<Response> {
    const stop = () => reader.cancel();
    signal.addEventListener("abort", stop);
    try {
      const r = await reader.read(text);
      return Response.json({ ...resultOf(text, r), audio: Buffer.from(r.audio).toString("base64") } satisfies TrialSpoken, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      if (err instanceof ReaderError) return notRun(sentence(err.message), err.code);
      throw err;
    } finally {
      signal.removeEventListener("abort", stop);
      reader.close();
    }
  }

  /** Reads every sentence, telling each result; `over` once the last cost is written down. */
  function checkAll(reader: Reader, over: () => void): ReadableStream<Uint8Array> {
    let stopped = false;
    const enc = new TextEncoder();
    async function run(out: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
      const tell = (line: TrialLine) => { if (!stopped) out.enqueue(enc.encode(`${JSON.stringify(line)}\n`)); };
      let why: string | null = null;
      for (const { text } of TRIAL_SENTENCES) {
        if (stopped) break;
        const started = d.now();
        try {
          tell({ type: "read", read: resultOf(text, await reader.read(text)) });
        } catch (err) {
          if (!(err instanceof ReaderError)) throw err;
          if (err.code !== "slow") { why = sentence(err.message); break; }
          tell({ type: "read", read: { text, transcript: "", same: false, fault: "slow", ms: d.now() - started, usd: err.usd } });
        }
      }
      tell({ type: "end", why });
      if (!stopped) out.close();
    }
    return new ReadableStream<Uint8Array>({
      start(out) {
        void run(out).catch((err: Error) => {
          console.error(`speech: the check of the realtime voice failed: ${err.message}`);
          if (!stopped) out.error(err);
        }).finally(() => { reader.close(); over(); });
      },
      cancel() {
        stopped = true;
        reader.cancel();
      },
    });
  }

  let busy = false;
  let lastAt = -Infinity;
  const isWrite = (method: string, p: string) => method === "POST" && [ONE_PATH, CHECK_PATH].includes(trim(p));
  return {
    matches: (p) => [ONE_PATH, CHECK_PATH].includes(trim(p)),
    isWrite,
    read: (_db, url) => fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`),
    async write(req, _db, pathname, session, port) {
      // Who and where come first: an agent or another machine never gets its body read.
      if (callerOfRequest(req)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (!ownerPlace(req, port)) return localOnly();
      if (busy || d.now() - lastAt < TRY_GAP_MS) return fail(STATUS.tooMany, BUSY);
      busy = true;
      let streaming = false; // the check gives the turn back itself, when it is over
      const over = () => { busy = false; };
      try {
        const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
        if (!checked.ok) return checked.res;
        const body = checked.body ?? {};
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        if (!isRealtimeVoice(body.voice)) return fail(STATUS.badRequest, `voice: send one of ${REALTIME_VOICES.join(", ")}`);
        const provider = body.provider ?? "openai";
        if (!isLiveProvider(provider)) return fail(STATUS.badRequest, "provider: send openai or server");
        const one = trim(pathname) === ONE_PATH;
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (one && (!text || text.length > READ_MAX_CHARS)) return fail(STATUS.badRequest, `text: 1 to ${READ_MAX_CHARS} characters`);
        const reader = await readerFor(provider, body.voice);
        if (reader instanceof Response) return reader;
        lastAt = d.now();
        if (one) return await readOne(reader, text, req.signal);
        streaming = true;
        return new Response(checkAll(reader, over), { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
      } catch (err) {
        return errorResponse(err, `POST ${trim(pathname)}`);
      } finally {
        if (!streaming) over();
      }
    },
  };
}

export const speechRealtimeModule: ApiModule = makeSpeechRealtimeModule();
