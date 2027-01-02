import { hostCall, HostCallError, hostStream } from "../host/host.client.ts";
import type { LinkFrame, OpenLink, SharedApp } from "../messages/messages.apps.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import { queueEars, type EarsFrame } from "../voice/voice.ears.types.ts";
import type { SetTimer } from "./nodes.child.ts";
import { defaultSetTimer } from "./nodes.supervisor.stream.ts";

/** Wait before `messages.follow` is tried again after it ended or was refused. */
export const LINK_RETRY_MS = 30_000;
/** Ears frames that wait for the host; more of them come from no honest laptop. */
const EARS_WAIT_MAX = 200;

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
    const ears: EarsFrame[] = [];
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
          onEvent: (e) => { if (!closed && mine === attempt && e.type === "messages") tell({ watch: e.watch, badges: e.badges, ...(e.ears && { ears: e.ears }) } satisfies LinkFrame); },
          onError: () => lost(mine),
          onClose: () => lost(mine),
        });
        if (mine === attempt) end = stop;
        else stop();
      } catch {
        lost(mine);
      }
    }

    /** One `messages.give` at a time; what arrives meanwhile is merged, newest wins, and goes next. Ears frames go one by one. */
    async function give(): Promise<void> {
      if (giving) return;
      giving = true;
      while ((waiting || ears.length) && !closed) {
        const args = { ...waiting, ...(ears.length && { ears: ears.shift() }) };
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
      hear({ watch, badges, ears: heard }) {
        const numbers = typeof watch === "boolean" || Array.isArray(badges);
        const sound = typeof heard === "object" && heard !== null && ears.length < EARS_WAIT_MAX;
        if (closed || (!numbers && !sound)) return;
        if (numbers) waiting = { ...waiting, ...(typeof watch === "boolean" && { watch }), ...(Array.isArray(badges) && { apps: badges as SharedApp[] }) };
        if (sound) queueEars(ears, heard as EarsFrame); // unchecked: the host checks it
        void give();
      },
      close() {
        closed = true;
        cancel?.();
        end?.();
        end = undefined;
        waiting = undefined;
        ears.length = 0;
      },
    };
  };
}
