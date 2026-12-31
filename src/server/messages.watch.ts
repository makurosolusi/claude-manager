import { hostCall, hostStream } from "../host/host.client.ts";
import type { MessagesAnswer, SharedApp } from "../messages/messages.apps.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import { messagesReader } from "./messages.api.ts";

// While a Messages card is open on the owner's other Mac (the host says `watch`), this Mac's badges are read and handed to the host.
// Every failure is silent: an older or stopped host is normal here, and nothing of a reading is ever logged.

const READ_MS = 10_000;
const RETRY_MS = 60_000;

export interface WatchDeps {
  read(): Promise<Pick<MessagesAnswer, "state" | "apps">>;
  call: typeof hostCall;
  stream: typeof hostStream;
  readKey(): Promise<string | null>;
  /** Runs `fn` once after `ms`; returns the cancel. */
  after(ms: number, fn: () => void): () => void;
}

const after: WatchDeps["after"] = (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

const DEPS: WatchDeps = { read: () => messagesReader.read(), call: hostCall, stream: hostStream, readKey: readDashboardKey, after };

/** What this Mac tells: its own apps, [] when it has none to tell, null when this reading says nothing. */
function shared({ state, apps }: Awaited<ReturnType<WatchDeps["read"]>>): SharedApp[] | null {
  if (state === "failed") return null;
  return state === "ok" ? apps.map(({ id, name, badge }) => ({ id, name, badge })) : [];
}

/** Holds `messages.follow`; returns the stop. */
export function startMessagesWatch(deps: WatchDeps = DEPS): () => void {
  let stopped = false;
  let key = "";
  let watching = false;
  let busy = false;
  let close: (() => void) | undefined;
  let cancelRead: (() => void) | undefined;
  let cancelRetry: (() => void) | undefined;

  /** One reading and its hand-over at a time; the next one is planned when this one ended. */
  async function tick(): Promise<void> {
    if (!watching || busy) return;
    busy = true;
    try {
      const apps = shared(await deps.read());
      if (apps && watching) await deps.call({ verb: "messages.give", args: { key, apps } }, { gapRetry: false });
    } catch {
      // The next reading tries again; a lost host also ends the stream, which reconnects.
    } finally {
      busy = false;
      if (watching) cancelRead = deps.after(READ_MS, () => void tick());
    }
  }

  function watch(on: boolean): void {
    if (on === watching) return;
    watching = on;
    cancelRead?.();
    if (on) void tick();
  }

  async function follow(): Promise<void> {
    let over = false;
    const lost = () => {
      if (over || stopped) return;
      over = true;
      watch(false);
      close?.(); // an error reply leaves the connection open
      cancelRetry = deps.after(RETRY_MS, () => void follow());
    };
    try {
      const read = await deps.readKey();
      if (stopped) return;
      if (!read) return lost();
      key = read;
      close = deps.stream(
        { verb: "messages.follow", args: { key } },
        {
          onEvent: (e) => {
            if (!over && !stopped && e.type === "messages" && typeof e.watch === "boolean") watch(e.watch);
          },
          onError: lost,
          onClose: lost,
        },
      );
    } catch {
      lost(); // a key that cannot be read is read again later
    }
  }

  void follow();
  return () => {
    stopped = true;
    watch(false);
    cancelRetry?.();
    close?.();
  };
}
