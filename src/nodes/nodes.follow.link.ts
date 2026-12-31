import { hostCall, HostCallError, hostStream } from "../host/host.client.ts";
import type { LinkFrame, OpenLink, SharedApp } from "../messages/messages.apps.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import type { SetTimer } from "./nodes.child.ts";
import { defaultSetTimer } from "./nodes.supervisor.stream.ts";

/** Wait before `messages.follow` is tried again after it ended or was refused. */
export const LINK_RETRY_MS = 30_000;

export interface HostLinkDeps {
  stream?: typeof hostStream;
  call?: typeof hostCall;
  readKey?: () => Promise<string | null>;
  setTimer?: SetTimer;
}

/**
 * The node's line to its host's hub. Silent throughout: a stopped or older host only means no numbers, and the follow
 * process that uses this prints envelopes and nothing else.
 */
export function hostLink({ stream = hostStream, call = hostCall, readKey = readDashboardKey, setTimer = defaultSetTimer }: HostLinkDeps = {}): OpenLink {
  return (who, tell) => {
    let closed = false;
    /** The current attempt; callbacks of an earlier stream are ignored. */
    let attempt = 0;
    let end: (() => void) | undefined;
    let cancel: (() => void) | undefined;
    let waiting: { watch?: boolean; apps?: SharedApp[] } | undefined;
    let giving = false;

    // An unreadable key file counts as no key.
    const key = () => readKey().catch(() => null);

    function lost(of: number): void {
      if (closed || of !== attempt) return;
      attempt++;
      end?.();
      end = undefined;
      cancel = setTimer(() => void listen(), LINK_RETRY_MS);
    }

    async function listen(): Promise<void> {
      const mine = ++attempt;
      const k = await key();
      if (closed) return;
      if (!k) return lost(mine);
      try {
        const stop = stream({ verb: "messages.follow", args: { key: k, principal: who } }, {
          onEvent: (e) => { if (!closed && mine === attempt && e.type === "messages") tell({ watch: e.watch, badges: e.badges } satisfies LinkFrame); },
          onError: () => lost(mine),
          onClose: () => lost(mine),
        });
        if (mine === attempt) end = stop;
        else stop();
      } catch {
        lost(mine);
      }
    }

    /** One `messages.give` at a time; what arrives meanwhile is merged, newest wins, and goes next. */
    async function give(): Promise<void> {
      if (giving) return;
      giving = true;
      while (waiting && !closed) {
        const args = waiting;
        waiting = undefined;
        const k = await key();
        if (!k || closed) continue;
        const of = attempt;
        try {
          await call({ verb: "messages.give", args: { key: k, principal: who, ...args } }, { gapRetry: false });
        } catch (err) {
          // Host down or older: these values are dropped, the other side sends them again.
          // "conflict": the hub has no line although our stream is open (another follower took it, then ended): register again.
          if (end && err instanceof HostCallError && err.code === "conflict") lost(of);
        }
      }
      giving = false;
    }

    void listen();
    return {
      hear({ watch, badges }) {
        if (closed || (typeof watch !== "boolean" && !Array.isArray(badges))) return;
        waiting = { ...waiting, ...(typeof watch === "boolean" && { watch }), ...(Array.isArray(badges) && { apps: badges as SharedApp[] }) };
        void give();
      },
      close() {
        closed = true;
        cancel?.();
        end?.();
        end = undefined;
        waiting = undefined;
      },
    };
  };
}
