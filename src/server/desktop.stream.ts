import type { Upstream, UpstreamEvents } from "./browser.frames.ts";
import type { desktop } from "./desktop.broker.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// The live picture of the Mac as an upstream of the browser hub (docs/plans/desktop-build-t2081.md section 5): one capture at
// a time, the next only after the last was taken on, nothing queued and nothing written to disk. It only shows: no input.

export type DesktopSource = Pick<typeof desktop, "enabled" | "frame" | "watching">;

export const DESKTOP_MAX_FPS = 5;
const DEFAULT_FPS = 2;
/** After a failed capture the view stays and tries again after this long. */
export const DESKTOP_RETRY_MS = 2000;

const capped = (fps: number) => Math.min(Math.max(1, fps), DESKTOP_MAX_FPS);

export function openDesktopUpstream(on: UpstreamEvents, o: { source: DesktopSource; maxFps?: number; retryMs?: number }): Upstream {
  let fps = capped(o.maxFps ?? DEFAULT_FPS);
  let seq = 0;
  /** A frame is out and not acked yet. */
  let unacked = false;
  let capturing = false;
  let stopped = false;
  let startedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failure = "";
  const release = o.source.watching();

  function stop() {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    release();
  }

  function plan(ms = Math.max(0, Math.ceil(startedAt + 1000 / fps - Date.now()))) {
    if (stopped || capturing || unacked || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void capture();
    }, ms);
  }

  async function capture() {
    capturing = true;
    startedAt = Date.now();
    let f: Awaited<ReturnType<DesktopSource["frame"]>>;
    try {
      f = await o.source.frame();
    } catch (err) {
      capturing = false;
      if (!stopped) failed(err as Error & { code?: unknown });
      return;
    }
    capturing = false;
    if (stopped) return;
    failure = "";
    unacked = true;
    on.frame({ data: f.data, w: f.w, h: f.h, seq: ++seq, app: f.app });
  }

  function failed(err: Error & { code?: unknown }) {
    if (err.code === "off") {
      stop();
      return on.ended(`${DESKTOP_NAME} is off`);
    }
    // A lasting failure is one line, not one every retry.
    if (err.message !== failure) console.warn(`dashboard: live picture of this Mac failed, trying again: ${(failure = err.message)}`);
    plan(o.retryMs ?? DESKTOP_RETRY_MS);
  }

  plan(0);
  return {
    send: () => false,
    ack(n) {
      if (n !== seq) return;
      unacked = false;
      plan();
    },
    setFps: (maxFps) => void (fps = capped(maxFps)),
    stop: async () => stop(),
  };
}
