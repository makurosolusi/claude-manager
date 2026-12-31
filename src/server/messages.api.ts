import { HelperError } from "../desktop/desktop.client.ts";
import { hostCall } from "../host/host.client.ts";
import { machineName } from "../host/manager.label.ts";
import { CHAT_APPS, countOf, type MessagesAnswer, type MessagesApp, type MessagesState, type OtherMac } from "../messages/messages.apps.ts";
import { joinApps, otherMacs } from "../messages/messages.join.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { desktop, type DesktopBroker } from "./desktop.broker.ts";
import { errorText } from "./desktop.deps.ts";
import type { RunCommand } from "./files.reveal.api.ts";
import { makeIcons, type Icons } from "./messages.icon.ts";
import { checkAsset } from "./notes.privacy.ts";
import { fail, trim } from "./policy.api.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// GET /api/messages -> MessagesAnswer (this Mac's apps joined with the other Macs' from the host); POST /api/messages/open { id } -> { ok: true } brings that app forward on this Mac.
// GET /api/messages/icon?id= -> the PNG of an app of the last reading (messages.icon.ts), else the one another Mac gave.
// Chat apps are the owner's alone: agents are refused on all. Readings are kept in memory only and never logged.

const BASE = "/api/messages";
const OPEN = `${BASE}/open`;
const ICON = `${BASE}/icon`;
const FORBIDDEN = 403;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const NOT_ALLOWED = 405;
const UNSUPPORTED = 501;
const BAD_GATEWAY = 502;
/** One reading, good or failed, serves every page this long. */
const FRESH_MS = 5000;
/** The host's other Macs may delay the page's answer by this much at most. */
const OTHERS_MS = 1000;
const KNOWN = new Map(CHAT_APPS.map((a) => [a.id, a.name]));
const OWNER_ONLY = "Only the owner's page reads or opens chat apps.";

type Broker = Pick<DesktopBroker, "enabled" | "view" | "badges">;
type Reading = Omit<MessagesAnswer, "here" | "mac">;
interface Badges {
  apps: { id: string; name: string; badge: string; social: boolean }[];
  unread: string[];
}

const run: RunCommand = async (argv) => Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited;

const isText = (v: unknown): v is string => typeof v === "string";

function checked(raw: unknown): Badges {
  const { apps, unread } = (raw ?? {}) as { apps?: unknown; unread?: unknown };
  const isApp = (a: any) => isText(a?.id) && a.id !== "" && isText(a.name) && isText(a.badge) && typeof a.social === "boolean";
  // Nothing of the answer goes into the message: it is logged.
  if (!Array.isArray(apps) || !apps.every(isApp) || !Array.isArray(unread) || !unread.every(isText)) throw new Error("the helper's answer to badges has another shape");
  return { apps, unread };
}

/** The chat apps of a reading; `before` are those of the last good one, for the names of apps whose badge could not be read. */
function chatApps({ apps, unread }: Badges, before: MessagesApp[]): MessagesApp[] {
  const failed = new Set(unread);
  const read = apps
    .filter((a) => KNOWN.has(a.id) || a.social)
    .map(({ id, name, badge }): MessagesApp => {
      if (failed.has(id)) return { id, name, badge: null, count: null };
      return { id, name, badge, count: countOf(badge) };
    });
  const listed = new Set(apps.map((a) => a.id));
  for (const id of failed) {
    const name = before.find((a) => a.id === id)?.name ?? KNOWN.get(id);
    if (!listed.has(id) && name !== undefined) read.push({ id, name, badge: null, count: null });
  }
  return read;
}

function makeReader(broker: Broker, now: () => number) {
  let good: { at: number; apps: MessagesApp[] } | null = null;
  let last: { done: number | null; reading: Promise<Reading> } | null = null;
  let logged = "";

  /** `wanted`: no newer reading and no switching off came in between; only then is anything kept. */
  async function take(wanted: () => boolean): Promise<Reading> {
    try {
      const apps = chatApps(checked(await broker.badges()), good?.apps ?? []);
      const made = { at: now(), apps };
      if (wanted()) {
        good = made;
        logged = "";
      }
      return { state: "ok", ...made };
    } catch (err) {
      // A lasting failure is one line, not one for every reading.
      if (wanted() && errorText(err) !== logged) console.warn(`messages: reading the badges failed: ${(logged = errorText(err))}`);
      const state: MessagesState = err instanceof HelperError && err.code === "permission" ? "permission" : "failed";
      return { state, at: good?.at ?? null, apps: (good?.apps ?? []).map((a) => ({ ...a, badge: null, count: null })) };
    }
  }

  return {
    read(): Promise<Reading> {
      const why = broker.view().state === "unsupported" ? "unsupported" : !broker.enabled() ? "off" : null;
      if (why) {
        good = last = null;
        return Promise.resolve({ state: why, at: null, apps: [] });
      }
      // A negative age means the clock was set back: not fresh.
      const age = last?.done == null ? 0 : now() - last.done;
      if (last && age >= 0 && age < FRESH_MS) return last.reading;
      const mine: NonNullable<typeof last> = { done: null, reading: take(() => last === mine).finally(() => (mine.done = now())) };
      last = mine;
      return mine.reading;
    },
    has: (id: unknown): id is string => good?.apps.some((a) => a.id === id) ?? false,
  };
}

/** The other Macs' last numbers from the host; none when it cannot tell in time. */
export function makeOthers(call: typeof hostCall = hostCall, readKey: () => Promise<string | null> = readDashboardKey, limitMs = OTHERS_MS): () => Promise<OtherMac[]> {
  const ask = async () => {
    const key = await readKey();
    return key ? otherMacs(await call({ verb: "messages.others", args: { key } }, { timeoutMs: limitMs, gapRetry: false })) : [];
  };
  return async () => {
    const late = Promise.withResolvers<OtherMac[]>();
    const timer = setTimeout(() => late.resolve([]), limitMs);
    try {
      return await Promise.race([ask(), late.promise]);
    } catch {
      return []; // a stopped or older host is normal: the card shows this Mac's apps, with no error and no log line
    } finally {
      clearTimeout(timer);
    }
  };
}

/** This process's one reading of this Mac's badges, for the page and the watch (messages.watch.ts). */
export const messagesReader = makeReader(desktop, Date.now);
/** And its one maker of icons, for both too. */
export const messagesIcons = makeIcons();

const picture = (png: Uint8Array): Response =>
  new Response(Buffer.from(png), { headers: { "content-type": "image/png", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });

/** The module; the broker, the command runner, the platform, the clock, the icon maker, the other Macs, the reader and this Mac's name are injectable for tests. */
export function makeMessagesModule(broker: Broker = desktop, start: RunCommand = run, platform: string = process.platform, now: () => number = Date.now, icons: Icons = makeIcons(), others: () => Promise<OtherMac[]> = makeOthers(), reader = makeReader(broker, now), mac: () => string = machineName): ApiModule {

  /** What the last GET /api/messages heard of the other Macs: their icons are served from it. */
  let macs: OtherMac[] = [];

  async function icon(req: Request | undefined, url: URL, session: WriteSession | undefined): Promise<Response> {
    const denied = checkAsset(req, session);
    if (denied) return denied;
    const id = url.searchParams.get("id");
    if (!reader.has(id)) {
      const theirs = macs.flatMap((m) => m.apps).find((a) => a.id === id && a.icon)?.icon;
      return theirs ? picture(Buffer.from(theirs, "base64")) : fail(NOT_FOUND, "no icon");
    }
    if (platform !== "darwin") return fail(NOT_FOUND, "no icon");
    try {
      const png = await icons(id);
      if (!png) return fail(NOT_FOUND, "no icon");
      return picture(png);
    } catch (err) {
      console.warn(`messages: making the icon of ${id} failed: ${errorText(err)}`);
      return fail(NOT_FOUND, "no icon");
    }
  }

  async function get(req: Request | undefined, url: URL, session: WriteSession | undefined, port: number | undefined): Promise<Response> {
    if (req && callerOfRequest(req)?.agent) return fail(FORBIDDEN, OWNER_ONLY);
    const denied = checkRead(req, session);
    if (denied) return denied;
    const [reading, heard] = await Promise.all([reader.read(), others()]);
    macs = heard;
    return Response.json({ ...reading, apps: joinApps(reading.apps, heard, now()), here: isLocal(req, url, port), mac: mac() } satisfies MessagesAnswer);
  }

  async function open(req: Request, session: WriteSession, port: number): Promise<Response> {
    if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, OWNER_ONLY);
    const passed = await checkWrite(req, { ...session, port, isWriteRoute: true });
    if (!passed.ok) return passed.res;
    if (!isLocal(req, new URL(req.url), port)) return fail(FORBIDDEN, "Apps open only on the computer that runs claude-manager.");
    if (platform !== "darwin") return fail(UNSUPPORTED, `open: not supported on ${platform}`);
    const id = (passed.body as { id?: unknown } | null)?.id;
    if (!reader.has(id)) return fail(BAD_REQUEST, "id: expected an app of the last reading");
    try {
      const code = await start(["open", "-b", id]);
      if (code !== 0) return fail(BAD_GATEWAY, `open exited with ${code}`);
    } catch (err) {
      return fail(BAD_GATEWAY, `open: ${errorText(err)}`);
    }
    return Response.json({ ok: true });
  }

  return {
    matches: (p) => [BASE, OPEN, ICON].includes(trim(p)),
    isWrite: (method, p) => method === "POST" && trim(p) === OPEN,
    read: (_db, url, req, session, port) => {
      const path = trim(url.pathname);
      if (path === ICON) return icon(req, url, session);
      return path === BASE ? get(req, url, session, port) : fail(NOT_ALLOWED, "method not allowed");
    },
    write: (req, _db, _p, session, port) => open(req, session, port),
  };
}

export const messagesModule: ApiModule = makeMessagesModule(desktop, run, process.platform, Date.now, messagesIcons, makeOthers(), messagesReader);
