import { timingSafeEqual } from "node:crypto";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { managersSettings } from "../config/config.managers.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import type { LocalFiles } from "../speech/local/local.ready.ts";
import { liveAddress } from "../speech/local/local.run.ts";
import { SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { providerKey } from "../speech/speech.keys.ts";
import type { LiveProviderId } from "../speech/speech.line.ts";
import { capWhy, type LiveLimits, liveUrl, type LiveSession, openLiveSession } from "../speech/speech.live.ts";
import { createLiveMeter, LIVE_BYTES_PER_S, liveUse } from "../speech/speech.live.meter.ts";
import { localListener } from "../speech/speech.local.ts";
import { accessOf, listModels, type ModelsDeps } from "../speech/speech.models.fetch.ts";
import { liveChosen } from "../speech/speech.live.config.ts";
import { liveModel, livePrice } from "../speech/speech.openai.ts";
import { ownLang } from "../speech/speech.own.lang.ts";
import type { LiveClientFrame, LiveEndCode, LiveServerFrame, UsageRow } from "../speech/speech.types.ts";
import { appendUsage, readUsage } from "../speech/speech.usage.ts";
import { listenLang } from "../telegram/telegram.lang.ts";
import { callerOfRequest, hostOf } from "./access.guard.ts";
import { localOnly, ownerPlace } from "./telegram.api.guard.ts";
import { isTunnelOrigin, isTunnelRequest, LOCAL_HOSTS, type WriteSession } from "./write.guard.ts";

// GET /api/speech/live (WebSocket): the owner's microphone to live transcription by this computer's own engine (free, nothing leaves it), or at OpenAI or his own server (Custom), relayed by
// this host, so the key goes only to that provider's saved address and every second is metered (Custom's at OpenAI's price). The frames are LiveClientFrame, LiveServerFrame and binary audio (speech.types.ts):
//   page: { hello, token }  -> ready | end      then audio frames while the owner speaks -> delta... or words...      { commit } -> final
// Owner only, from this computer or his own ssh tunnel, with this dashboard's session token. One session at a time: a new one
// replaces the old. Nothing is sent to a provider unless speech.live names it and the month's cap is not reached, and a session at a provider
// ends once this computer is chosen.

export const SPEECH_LIVE_PATH = "/api/speech/live";
/** The page must say hello within this. */
export const LIVE_HELLO_MS = 5_000;
/** How often a session at a provider looks whether this computer was chosen meanwhile. */
const LIVE_WATCH_MS = 1_000;
/** The biggest audio frame: one second. */
export const LIVE_FRAME_MAX = LIVE_BYTES_PER_S;
const TEXT_FRAME_MAX = 1_024;
/** Words waiting for a page that doesn't read them, in bytes, before the session ends. */
const PAGE_BUFFER_MAX = 256 * 1_024;
const HTTP = { badRequest: 400, forbidden: 403, conflict: 409 } as const;
const CLOSE_NORMAL = 1000;

/** `timer`: the wait for hello, then the next look at the settings. */
export interface LiveData { live: { hello: boolean; closed: boolean; session: LiveSession | null; timer: ReturnType<typeof setTimeout> | null } }
type Ws = ServerWebSocket<LiveData>;
export interface LiveDeps {
  config: () => Promise<Config>;
  key: (id: LiveProviderId, c: Config) => Promise<string | null>;
  /** The realtime address of this computer's engine, started when it isn't running, and the token for it. */
  engine: () => Promise<{ base: string; key: string }>;
  /** The files of this computer: only looked for. */
  files?: LocalFiles;
  rows: () => Promise<UsageRow[]>;
  usage: (row: UsageRow) => Promise<void>;
  /** The provider's address instead of the saved one (tests: a local fake). */
  base?: string;
  limits?: Partial<LiveLimits>;
  helloMs?: number;
  watchMs?: number;
  now: () => number;
}
const DEPS: LiveDeps = {
  config: loadConfig, key: (id, c) => providerKey(id, c, readVaultValue), rows: () => readUsage(0), usage: (row) => appendUsage(row), now: Date.now,
  engine: liveAddress,
};
/** Why no session starts, per provider. */
const NO: Readonly<Record<LiveProviderId, { address: string; key: string; model: string; list: string }>> = {
  openai: { address: "OpenAI's saved address can't be used", key: "there is no OpenAI key", model: "your OpenAI key has no live model", list: "OpenAI's models could not be read" },
  server: { address: "your server's saved address can't be used", key: "there is no key for your server", model: "your server lists no model for live words", list: "your server's models could not be read" },
};

const fail = (status: number, error: string) => Response.json({ error }, { status });
const sameToken = (given: unknown, token: string): boolean => {
  const [a, b] = [Buffer.from(typeof given === "string" ? given : ""), Buffer.from(token)];
  return a.length === b.length && timingSafeEqual(a, b);
};

export function createLiveSocket(session: WriteSession, port: number, over: Partial<LiveDeps> = {}) {
  const d: LiveDeps = { ...DEPS, ...over };
  const local = LOCAL_HOSTS.map((h) => `${h}:${port}`);
  /** The newest session: starting, running or over. */
  let current: { ws: Ws; over: () => Promise<void> } | null = null;

  /** Undefined once upgraded. No CORS headers on a refusal. */
  function upgrade(req: Request, server: Server<unknown>): Response | undefined {
    if (callerOfRequest(req)?.agent) return fail(HTTP.conflict, "Only the owner can do this: live transcription carries the owner's voice and costs money. Ask them.");
    if (session.readOnly || session.token === null) return fail(HTTP.forbidden, "dashboard is read-only (started with --read-only)");
    if (!local.includes(hostOf(req)) && !isTunnelRequest(req)) return fail(HTTP.forbidden, "forbidden host");
    const origin = req.headers.get("origin");
    if (!origin || !(local.some((h) => origin === `http://${h}`) || isTunnelOrigin(req, origin))) return fail(HTTP.forbidden, "forbidden origin");
    if (!ownerPlace(req, port)) return localOnly();
    const data: LiveData = { live: { hello: false, closed: false, session: null, timer: null } };
    return server.upgrade(req, { data }) ? undefined : fail(HTTP.badRequest, "expected a WebSocket upgrade");
  }

  /** Sends a frame to the page; an `end` closes it. */
  function tell(ws: Ws, f: LiveServerFrame): void {
    const live = ws.data.live;
    if (live.closed) return;
    ws.send(JSON.stringify(f));
    if (f.type === "end") {
      live.closed = true;
      if (live.timer) clearTimeout(live.timer);
      ws.close(CLOSE_NORMAL, f.code);
    } else if (ws.getBufferedAmount() > PAGE_BUFFER_MAX) void stop(ws, "slow", "the page does not keep up");
  }
  /** Ends whatever runs on `ws`; resolves when its cost is written down. */
  async function stop(ws: Ws, code: LiveEndCode, why: string): Promise<void> {
    const s = ws.data.live.session;
    if (s) await s.end(code, why);
    else tell(ws, { type: "end", code, why });
  }

  /** Ends a provider's session once this computer is chosen, also from another tab: the owner's voice goes nowhere else from then on. */
  function watch(ws: Ws): void {
    const live = ws.data.live;
    let logged = false;
    const look = async () => {
      try {
        const c = await d.config();
        if (!live.closed && liveChosen(c) === "local") return void stop(ws, "off", "this computer writes your words now");
      } catch (err) {
        if (!logged) console.error(`speech: the settings could not be read during a live session, looking again: ${(err as Error).message}`);
        logged = true;
      }
      if (!live.closed) live.timer = setTimeout(look, d.watchMs ?? LIVE_WATCH_MS);
    };
    live.timer = setTimeout(look, 0); // at once: the choice may have changed while the session was starting
  }

  /** A session at this computer's own engine: nothing leaves it, no key, no cost, no limit; its seconds are still written down. */
  async function startLocal(ws: Ws, lang: string): Promise<void> {
    const model = localListener(lang)?.id;
    if (!model) throw new Error(`this computer has no listening model for "${lang}"`);
    const { base, key } = await d.engine();
    if (ws.data.live.closed) return; // the page left meanwhile
    ws.data.live.session = openLiveSession({
      provider: "local", url: liveUrl(base), key, model, lang, capUsd: Infinity, limits: d.limits, sink: (f) => tell(ws, f),
      meter: createLiveMeter({ id: "local", model, usdPerHour: 0, usedUsd: 0, capUsd: Infinity, write: d.usage, now: d.now }),
    });
  }

  /** Opens the session of a page that said hello, after the one before it is over and paid for. */
  async function start(ws: Ws): Promise<void> {
    const before = current;
    let done!: () => void;
    const started = new Promise<void>((r) => { done = r; });
    current = { ws, over: async () => { await stop(ws, "replaced", "another tab or recording took over"); await started; await ws.data.live.session?.end("replaced", ""); } };
    try {
      await before?.over();
      const [c, rows] = await Promise.all([d.config(), d.rows()]);
      const no = (code: LiveEndCode, why: string) => tell(ws, { type: "end", code, why });
      const use = liveUse(rows, c, d.now(), d.files);
      if (use.source === "browser") return no("off", "live transcription by OpenAI is off");
      if (use.source === "local") return await startLocal(ws, ownLang(c));
      if (use.reached) return no("cap", capWhy(use.capUsd));
      const id = use.source;
      const models: ModelsDeps = { config: c, key: () => d.key(id, c), ...(d.base ? { base: { [id]: d.base } } : {}) };
      const { base, key } = await accessOf(id, models);
      if (!base) return no("provider", NO[id].address);
      if (!key) return no("no-key", NO[id].key);
      const listed = await listModels(id, "all", models);
      const model = liveModel(listed.models);
      const price = model && livePrice(model);
      if (!model || !price) return no("no-model", listed.list.state === "failed" ? `${NO[id].list} (${listed.list.why})` : NO[id].model);
      if (ws.data.live.closed) return; // the page left meanwhile
      ws.data.live.session = openLiveSession({
        provider: id, url: liveUrl(base), key, model: model.id, lang: listenLang(managersSettings(c).settings.ownerLanguage), capUsd: use.capUsd, limits: d.limits, sink: (f) => tell(ws, f),
        meter: createLiveMeter({ id, model: model.id, usdPerHour: price.usd, usedUsd: use.usedUsd, capUsd: use.capUsd, write: d.usage, now: d.now }),
      });
      watch(ws);
    } catch (err) {
      console.error(`speech: a live session could not start: ${(err as Error).message}`);
      tell(ws, { type: "end", code: "provider", why: "it could not start" });
    } finally {
      done();
    }
  }

  function parse(raw: string): LiveClientFrame | null {
    try {
      const v = raw.length > TEXT_FRAME_MAX ? null : (JSON.parse(raw) as LiveClientFrame | null);
      return v && typeof v === "object" && (v.type === "hello" || v.type === "commit") ? v : null;
    } catch {
      return null; // not JSON: refused by the caller like any other wrong frame
    }
  }

  const websocket: WebSocketHandler<LiveData> = {
    open(ws) {
      ws.data.live.timer = setTimeout(() => void stop(ws, "protocol", "no hello came"), d.helloMs ?? LIVE_HELLO_MS);
    },
    message(ws, raw) {
      const live = ws.data.live;
      if (live.closed) return;
      if (typeof raw !== "string") {
        if (!live.session || raw.byteLength === 0 || raw.byteLength % 2 || raw.byteLength > LIVE_FRAME_MAX) return void stop(ws, "protocol", "the page sent audio that can't be used");
        return live.session.audio(raw);
      }
      const f = parse(raw);
      if (live.hello) return f?.type === "commit" && live.session ? live.session.commit() : void stop(ws, "protocol", "the page sent an unknown frame");
      if (f?.type !== "hello" || !sameToken(f.token, session.token ?? "")) return void stop(ws, "protocol", "this page is not signed in to the dashboard");
      live.hello = true;
      if (live.timer) clearTimeout(live.timer);
      void start(ws);
    },
    close(ws) {
      const live = ws.data.live;
      live.closed = true;
      if (live.timer) clearTimeout(live.timer);
      void live.session?.end("replaced", ""); // the page is gone: OpenAI's socket closes and the cost is written down (the next session waits for that)
    },
  };

  return { upgrade, websocket };
}
export type LiveSocket = ReturnType<typeof createLiveSocket>;
