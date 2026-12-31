import { createFeed } from "./chats.feed.ts";
import { meOf } from "./chats.map.ts";
import { ChatsFail, logKind, makeMtcute, NoAnswer, troubleOf, within, type ChatsClient, type MakeClient } from "./chats.mtcute.ts";
import { createPictures, createSender } from "./chats.send.ts";
import { chatsChanged } from "./chats.signal.ts";
import { createSignIn, later, quietly } from "./chats.signin.ts";
import { CHATS_IDLE_MS, type ChatsState } from "./chats.types.ts";
import { appOf, createVault, type ChatsApp, type ChatsVault } from "./chats.vault.ts";

// The one connection to his own Telegram: linking, coming back by itself, closing when nobody looks. Everything is started by a
// request of his page; without one there is no client, no timer and no library. Nothing here rejects unheard: a failure ends in the
// state the page shows, or in the answer of the request that waited for it.

export interface Times {
  idleMs: number;
  signIdleMs: number;
  /** Until a call, a connection or a step of the sign-in counts as "Telegram can't be reached". */
  answerMs: number;
  /** The library's own reconnect gets this long before we start over. */
  graceMs: number;
  retryMs: readonly [first: number, most: number];
  refreshMs: number;
}
const TIMES: Times = { idleMs: CHATS_IDLE_MS, signIdleMs: 60_000, answerMs: 15_000, graceMs: 10_000, retryMs: [2_000, 60_000], refreshMs: 5 * 60_000 };
export interface LinkDeps { vault: ChatsVault; client: MakeClient; changed: () => void; times: Partial<Times> }

type Why = Extract<ChatsState, { step: "trouble" }>["why"];
/** `up` rejects with a ChatsFail when it never came up. */
interface Line { client: ChatsClient | null; up: Promise<void>; usable: boolean }

const WAIT = "Telegram asks to wait a little.";
const unlinked = () => new ChatsFail("unlinked", "Telegram is not linked on this computer.");
const offline = () => new ChatsFail("offline", "Telegram can't be reached right now.");

function refusal(err: unknown): ChatsFail {
  if (err instanceof ChatsFail) return err;
  const why = troubleOf(err);
  switch (why.kind) {
    case "wait": return new ChatsFail("wait", WAIT, Date.now() + why.ms);
    case "offline": return offline();
    case "ended": return unlinked();
    case "no-chat": return new ChatsFail("no-chat", "This conversation is not there any more.");
    case "no-write": return new ChatsFail("no-write", "You can't write in this conversation.");
    case "no-message": return new ChatsFail("no-message", "This message is no longer there.");
    default: return new ChatsFail("failed", "Telegram refused this. Try again in a moment.");
  }
}

export function createLink(over: Partial<LinkDeps> = {}) {
  const { vault = createVault(), client: make = makeMtcute, changed = chatsChanged } = over;
  const t: Times = { ...TIMES, ...over.times };

  let secrets: { app: ChatsApp | null; session: string | null } | null = null; // null: not read yet, or not readable
  let opening: Promise<void> | null = null;
  let line: Line | null = null;
  let me: { id: string; name: string } | null = null;
  let trouble: Why | null = null;
  let ended = false;
  /** Not connected since then, while there is a list to show. */
  let since: number | null = null;
  /** Telegram asked for silence until then: nothing at all is sent. */
  let waitUntil = 0;
  let pause = 0;
  let leaving: Promise<void> | null = null;

  const timers: Partial<Record<"idle" | "retry" | "grace" | "refresh", ReturnType<typeof later>>> = {};
  const stop = (name: keyof typeof timers) => { clearTimeout(timers[name]); delete timers[name]; };
  const arm = (name: keyof typeof timers, fn: () => void, ms: number) => { stop(name); timers[name] = later(() => { delete timers[name]; fn(); }, ms); };

  const feed = createFeed({ call, changed });
  const sender = createSender(feed, call);
  const pictures = createPictures(feed, call);
  const signing = createSignIn({
    make, changed, times: t,
    save: (session) => vault.saveSession(session),
    forget: () => vault.removeSession(),
    signedIn(client, session) {
      secrets!.session = session;
      raise({ client, usable: false, up: Promise.resolve() }, (mine) => settle(mine));
      changed();
    },
    failed(err) {
      logKind("sign-in", err);
      troubled(err, beginSign, false);
    },
    notSaved() {
      trouble = "vault";
      changed();
    },
  });

  // ---------------------------------------------------------------- what the page sees

  function state(): ChatsState {
    const sign = signing.state();
    if (sign) return sign;
    if (!secrets) return { step: "trouble", why: "vault", until: null, linked: false };
    const linked = secrets.session !== null;
    if (linked && !secrets.app) return { step: "trouble", why: "app", until: null, linked };
    const rows = linked ? feed.rows() : null;
    if (rows && me) return { step: "ready", me, chats: rows, unread: rows.reduce((n, c) => n + (c.muted ? 0 : c.unread), 0), since };
    if (trouble) return { step: "trouble", why: trouble, until: trouble === "wait" ? waitUntil : null, linked };
    return linked ? { step: "connecting" } : { step: "unlinked", app: secrets.app !== null, ended };
  }

  /** The secrets, once; an unreadable store is asked again by the next request. */
  function open(): Promise<void> {
    if (secrets) return Promise.resolve();
    return opening ??= vault.read().then((got) => { secrets = got; }, (err) => logKind("read the secret store", err)).finally(() => { opening = null; });
  }

  function watched(): void {
    signing.looked();
    arm("idle", close, t.idleMs);
  }

  /** GET /api/chats: shows what is known, and is the sign that somebody looks. */
  async function look(): Promise<ChatsState> {
    watched();
    await open();
    if (secrets?.session && secrets.app && !line && !timers.retry && !leaving) connect();
    return state();
  }

  /** Nobody looks: no connection, no timer. The list stays for the next time. */
  function close(): void {
    stop("idle");
    stop("retry");
    signing.drop();
    feed.dropAsked();
    dropLine();
    if (trouble === "offline" || trouble === "wait") trouble = null;
    pause = 0;
  }

  // ---------------------------------------------------------------- the connection

  function dropLine(): void {
    stop("grace");
    stop("refresh");
    const old = line;
    line = null;
    if (!old) return;
    if (feed.rows()) since ??= Date.now();
    if (old.client) void quietly("close the connection", old.client.destroy());
  }

  /** Makes `mine` the line and brings it up; its failure decides the state, and is told to whoever waits. */
  function raise(mine: Line, bring: (mine: Line) => Promise<void>): Line {
    line = mine;
    mine.up = bring(mine).catch((err) => {
      if (line === mine) lost(err);
      throw refusal(err);
    });
    mine.up.catch(() => undefined); // heard above; often nobody waits for it
    return mine;
  }

  /** Starts connecting; two callers at the same moment share it. */
  function connect(): Line {
    if (line) return line;
    stop("retry");
    return raise({ client: null, usable: false, up: Promise.resolve() }, async (mine) => {
      if (Date.now() < waitUntil) throw new ChatsFail("wait", WAIT, waitUntil);
      const { app, session } = secrets!;
      const client = await make(app!);
      if (line !== mine) return quietly("close the connection", client.destroy());
      mine.client = client;
      await within(client.start(session!), t.answerMs);
      await settle(mine);
    });
  }

  /** The list is read before anybody may use the line: the library only knows the chats it was told about. */
  async function settle(mine: Line): Promise<void> {
    const client = mine.client!;
    if (!mine.usable) listen(client, mine);
    const [user, list] = await within(client.me().then(async (u) => [u, await feed.read(client, u.id)] as const), t.answerMs);
    if (line !== mine) return;
    me = meOf(user);
    feed.apply(list, user.id, since !== null);
    mine.usable = true;
    [since, trouble, pause, ended] = [null, null, 0, false];
    arm("refresh", () => void again(mine), t.refreshMs);
    changed();
  }

  /** The list once more, while connected. A failure is the connection's: it starts over. */
  async function again(mine: Line): Promise<void> {
    if (Date.now() < waitUntil) return arm("refresh", () => void again(mine), waitUntil - Date.now());
    await settle(mine).catch((err) => { if (line === mine) lost(err); });
  }

  function listen(client: ChatsClient, mine: Line): void {
    const only = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => { if (line === mine) fn(...a); };
    const { message, edited, deleted, read } = feed.events;
    client.listen({
      message: only(message), edited: only(edited), deleted: only(deleted), read: only(read),
      line: only((up) => {
        if (!mine.usable) return;
        if (up && timers.grace) {
          stop("grace");
          void again(mine);
        } else if (!up && !timers.grace) {
          since ??= Date.now();
          arm("grace", () => lost(new NoAnswer("away for too long")), t.graceMs);
          changed();
        }
      }),
      error(err) {
        logKind("from the library", err);
        if (line === mine && troubleOf(err).kind === "ended") sessionOver();
      },
    });
  }

  /** The line broke or never came up: tried again as long as somebody looks. */
  function lost(err: unknown): void {
    if (troubleOf(err).kind === "ended") return sessionOver();
    logKind("connection", err);
    dropLine();
    troubled(err, connect, true);
  }

  /** Says what is wrong, and tries `retry` when that can help: after the time Telegram asked for, or with growing pauses. */
  function troubled(err: unknown, retry: () => void, always: boolean): void {
    const why = troubleOf(err);
    if (why.kind === "wait" || Date.now() < waitUntil) {
      if (why.kind === "wait") waitUntil = Math.max(waitUntil, Date.now() + why.ms);
      trouble = "wait";
      arm("retry", retry, waitUntil - Date.now());
    } else if (why.kind === "app") {
      // Telegram does not know these numbers: he has to give them again.
      trouble = "app";
      if (secrets) secrets.app = null;
      void quietly("forget the registration", vault.removeApp());
    } else {
      trouble = why.kind === "offline" ? "offline" : "failed";
      pause = Math.min(pause * 2 || t.retryMs[0], t.retryMs[1]);
      if (always || why.kind === "offline") arm("retry", retry, pause);
    }
    changed();
  }

  /** He signed this device out on his phone, or the account is gone. */
  function sessionOver(): void {
    forget();
    ended = true;
    changed();
    void quietly("forget the ended session", vault.removeSession());
  }

  /** Empties the memory of this account. */
  function forget(): void {
    stop("retry");
    feed.clear();
    dropLine();
    if (secrets) secrets.session = null;
    [me, since, trouble, pause] = [null, null, null, 0];
    sender.clear();
    pictures.clear();
  }

  /** Runs one question to Telegram: connects first when needed, keeps the silence Telegram asked for, and never waits for ever. */
  async function call<T>(fn: (c: ChatsClient) => Promise<T>): Promise<T> {
    await open();
    if (!secrets) throw new ChatsFail("failed", "This computer's secret store can't be read.");
    if (!secrets.session || !secrets.app) throw unlinked();
    if (Date.now() < waitUntil) throw new ChatsFail("wait", WAIT, waitUntil);
    // A line closed for idleness gets a new end; a running one is not put off, as the server asks questions by itself too.
    if (!timers.idle) arm("idle", close, t.idleMs);
    const mine = connect();
    await mine.up;
    if (line !== mine || !mine.client) throw offline();
    try {
      return await within(fn(mine.client), t.answerMs);
    } catch (err) {
      const why = troubleOf(err);
      if (why.kind === "wait" && why.everywhere) waitUntil = Math.max(waitUntil, Date.now() + why.ms);
      if (why.kind === "ended" && line === mine) sessionOver();
      if (why.kind === "failed" && !(err instanceof ChatsFail)) logKind("a request", err);
      throw refusal(err);
    }
  }

  // ---------------------------------------------------------------- what he asks for

  function beginSign(): void {
    stop("retry");
    [trouble, ended] = [null, false];
    if (secrets?.app) signing.begin(secrets.app);
  }

  /** POST /link */
  async function link(body: { id?: unknown; hash?: unknown }): Promise<ChatsState> {
    const given = body.id !== undefined || body.hash !== undefined;
    const app = given ? appOf(body.id, body.hash) : null;
    if (given && !app) throw new ChatsFail("bad-request", "The number is digits only, the hash 32 letters and digits.");
    watched();
    await leaving;
    await open();
    if (!secrets) return state();
    if (!app && !secrets.app) throw new ChatsFail("bad-request", "The registration's numbers are needed first.");
    if (app) {
      try {
        await vault.saveApp(app);
      } catch (err) {
        logKind("save the registration", err);
        trouble = "vault";
        return state();
      }
      signing.drop();
      secrets.app = app;
      trouble = null;
    }
    if (secrets.session) connect();
    else if (Date.now() < waitUntil) {
      trouble = "wait";
      arm("retry", beginSign, waitUntil - Date.now());
    } else if (!signing.state()) beginSign();
    return state();
  }

  /** DELETE /link. Without a network the session is still removed here: nobody can use it then, but his phone goes on listing it. */
  async function unlink(app: boolean): Promise<ChatsState> {
    signing.drop();
    stop("retry");
    await leaving;
    await open();
    if (!secrets) return state();
    leaving = (async () => {
      try {
        if (secrets.session) {
          await quietly("sign out", call((c) => c.logOut()));
          forget();
          await vault.removeSession();
        }
        [trouble, ended] = [null, false];
        if (app) {
          await vault.removeApp();
          secrets.app = null;
        }
      } catch (err) {
        logKind("remove from the secret store", err);
        trouble = "vault";
      }
    })();
    await leaving;
    leaving = null;
    changed();
    return state();
  }

  /** Before anything about one conversation: there has to be a list. */
  async function listed(): Promise<void> {
    if (!feed.rows()) await call(async () => undefined);
  }

  return {
    look, link, unlink, close,
    password: (given: unknown): ChatsState => signing.password(given),
    async page(id: string, q: { before?: number; limit: number }) { await listed(); return feed.page(id, q, since === null); },
    async send(id: string, body: Record<string, unknown>) { await listed(); return { message: await sender.send(id, body) }; },
    async read(id: string, upTo: number) { await listed(); return { unread: await feed.markRead(id, upTo) }; },
    async avatar(id: string) { await listed(); return pictures.avatar(id); },
    async photo(id: string, seq: number) { await listed(); return pictures.photo(id, seq); },
  };
}
export type ChatsLink = ReturnType<typeof createLink>;

/** The one of this server. The seam: tests and scratch scripts put one with a fake client here, `ownChats.link = createLink({ client, vault })`. */
export const ownChats: { link: ChatsLink } = { link: createLink() };
