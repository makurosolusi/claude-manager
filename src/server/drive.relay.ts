import { hostCall } from "../host/host.client.ts";
import { driveTabWaitMs, type DriveEvent, type DriveResult } from "../host/drive.types.ts";
import type { Ws } from "./managers.hub.ts";

// T-838 Track B: the dashboard server hands a host `drive` event to ONE owner tab and passes its `dresult` back to the host
// (`ui.drive.done`). Plan: docs/plans/manager-drives-dashboard-t838.md

export interface DriveRelayDeps {
  send: (ws: Ws, frame: DriveEvent) => void;
  /** Owner sockets that may be driven (hello'd and writable checked here; read-only dashboards pass none). */
  tabs: () => Iterable<Ws>;
  /** Reports a tab's answer to the host; defaults to host `ui.drive.done`. */
  done?: (id: string, result: DriveResult) => Promise<unknown>;
  timeoutMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

const fail = (error: NonNullable<DriveResult["error"]>, detail: string): DriveResult => ({ ok: false, error, detail });

/**
 * The tab to drive: hello'd, has reported its state (`dactive`), visible, most recently active.
 * `none` when no tab reported, `hidden` when every reporting tab is in the background.
 */
export function pickTab(tabs: Iterable<Ws>): Ws | "none" | "hidden" {
  let best: Ws | null = null;
  let seen = false;
  for (const ws of tabs) {
    if (!ws.data.hello || ws.data.activeAt === undefined) continue;
    seen = true;
    if (ws.data.visible && (!best || ws.data.activeAt > best.data.activeAt!)) best = ws;
  }
  return best ?? (seen ? "hidden" : "none");
}

export function createDriveRelay(d: DriveRelayDeps) {
  // A plan waits for the owner's Run and runs several steps (T-857), so its wait comes from its args.
  const waitOf = (e: DriveEvent) => d.timeoutMs ?? driveTabWaitMs(e.args);
  const now = d.now ?? Date.now;
  const log = d.log ?? ((m: string) => console.warn(m));
  const doneCall = d.done ?? ((id: string, result: DriveResult) => hostCall({ verb: "ui.drive.done", args: { id, result } }));
  const pending = new Map<string, { ws: Ws; timer: ReturnType<typeof setTimeout> }>();

  function reply(id: string, result: DriveResult) {
    const p = pending.get(id);
    if (p) clearTimeout(p.timer);
    pending.delete(id);
    doneCall(id, result).catch((err: Error) => log(`dashboard: ui.drive.done for ${id}: ${err.message}`));
  }

  return {
    /** A host `drive` event: send it to the picked tab, or answer no-tab / hidden at once. */
    deliver(event: DriveEvent) {
      if (pending.has(event.id)) return;
      const tab = pickTab(d.tabs());
      if (tab === "none") return reply(event.id, fail("no-tab", "no dashboard tab can be driven; ask the owner to open the dashboard"));
      if (tab === "hidden") return reply(event.id, fail("hidden", "the dashboard is in the background; ask the owner to bring it to the front"));
      const timeoutMs = waitOf(event);
      const timer = setTimeout(() => reply(event.id, fail("timeout", `the dashboard tab did not answer within ${timeoutMs / 1000} s`)), timeoutMs);
      pending.set(event.id, { ws: tab, timer });
      d.send(tab, event);
    },
    /** `dactive`: the tab gained focus or changed visibility. */
    onActive(ws: Ws, visible: boolean) {
      ws.data.visible = visible === true;
      ws.data.activeAt = now();
    },
    /** `dresult`: accepted only from the socket the op went to; false when ignored. */
    onResult(ws: Ws, id: unknown, result: unknown): boolean {
      const p = typeof id === "string" ? pending.get(id) : undefined;
      if (!p || p.ws !== ws) return false;
      if (!result || typeof result !== "object" || typeof (result as DriveResult).ok !== "boolean") return false;
      reply(id as string, result as DriveResult);
      return true;
    },
    /** The socket closed: its open ops end now instead of at the timeout. */
    leave(ws: Ws) {
      for (const [id, p] of pending) if (p.ws === ws) reply(id, fail("no-tab", "the dashboard tab closed"));
    },
    stop() {
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
    },
  };
}

export type DriveRelay = ReturnType<typeof createDriveRelay>;
