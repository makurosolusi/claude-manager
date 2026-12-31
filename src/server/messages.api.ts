import { HelperError } from "../desktop/desktop.client.ts";
import { CHAT_APPS, type MessagesAnswer, type MessagesApp, type MessagesState } from "../messages/messages.apps.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { desktop, type DesktopBroker } from "./desktop.broker.ts";
import { errorText } from "./desktop.deps.ts";
import type { RunCommand } from "./files.reveal.api.ts";
import { fail, trim } from "./policy.api.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// GET /api/messages -> MessagesAnswer; POST /api/messages/open { id } -> { ok: true } brings that app forward on this Mac.
// Chat apps are the owner's alone: agents are refused on both. Readings are kept in memory only and never logged.

const BASE = "/api/messages";
const OPEN = `${BASE}/open`;
const FORBIDDEN = 403;
const BAD_REQUEST = 400;
const NOT_ALLOWED = 405;
const UNSUPPORTED = 501;
const BAD_GATEWAY = 502;
/** One reading, good or failed, serves every page this long. */
const FRESH_MS = 5000;
/** "1,234" and "1.234" are thousands; "99+" or "•" are no number. */
const NUMBER = /^(\d+|\d{1,3}([.,]\d{3})+)$/;
const KNOWN = new Map(CHAT_APPS.map((a) => [a.id, a.name]));
const OWNER_ONLY = "Only the owner's page reads or opens chat apps.";

type Broker = Pick<DesktopBroker, "enabled" | "view" | "badges">;
type Reading = Omit<MessagesAnswer, "here">;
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
      return { id, name, badge, count: NUMBER.test(badge) ? Number(badge.replace(/[.,]/g, "")) : null };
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

/** The module; the broker, the command runner, the platform and the clock are injectable for tests. */
export function makeMessagesModule(broker: Broker = desktop, start: RunCommand = run, platform: string = process.platform, now: () => number = Date.now): ApiModule {
  const reader = makeReader(broker, now);

  async function get(req: Request | undefined, url: URL, session: WriteSession | undefined, port: number | undefined): Promise<Response> {
    if (req && callerOfRequest(req)?.agent) return fail(FORBIDDEN, OWNER_ONLY);
    const denied = checkRead(req, session);
    if (denied) return denied;
    return Response.json({ ...(await reader.read()), here: isLocal(req, url, port) } satisfies MessagesAnswer);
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
    matches: (p) => [BASE, OPEN].includes(trim(p)),
    isWrite: (method, p) => method === "POST" && trim(p) === OPEN,
    read: (_db, url, req, session, port) => (trim(url.pathname) === BASE ? get(req, url, session, port) : fail(NOT_ALLOWED, "method not allowed")),
    write: (req, _db, _p, session, port) => open(req, session, port),
  };
}

export const messagesModule: ApiModule = makeMessagesModule();
