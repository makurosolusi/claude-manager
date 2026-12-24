import type { ManagerRecord } from "../host/manager.record.ts";
import { t as notes, type OwnerLang } from "./telegram.lang.ts";
import type { PendingMessage } from "./telegram.relay.ts";
import type { OutItem } from "./telegram.types.ts";

// Silence watchdog: an owner message still waiting for its answer gets one progress ping after WATCHDOG_PING_MS and one
// alert naming the cause after WATCHDOG_ALERT_MS. It runs on the host's tick, so each fires at most one tick late.

export const WATCHDOG_PING_MS = 3 * 60_000;
export const WATCHDOG_ALERT_MS = 10 * 60_000;

export type SilenceCause = "busy" | "suspended" | "connection";

/** Why a silent manager is silent: its connection moved or failed, its session is stopped, else it is busy. */
export function causeOf(m: Pick<ManagerRecord, "status" | "exit"> | undefined): SilenceCause {
  if (m?.exit?.reason === "connection") return "connection";
  return m && (m.status === "suspended" || m.status === "exited") ? "suspended" : "busy";
}

export interface WatchdogDeps {
  pending: () => PendingMessage[];
  push: (item: OutItem) => void;
  nameOf: (managerId: string) => string;
  lang: () => OwnerLang;
  /** What the manager's running turn is about, or null. */
  doing: (managerId: string) => string | null;
  managers: () => Pick<ManagerRecord, "id" | "status" | "exit">[];
  now: () => number;
  /** The host log: the alert is recorded there as a bug line. */
  log: (line: string) => void;
}

export interface Watchdog {
  /** Checks every pending message; call it on the host's timer. */
  tick(): void;
}

/** Creates the watchdog; what it already said is kept per message, so a message is pinged once and alerted once. */
export function createWatchdog(d: WatchdogDeps): Watchdog {
  const said = new Map<string, { ping: boolean; alert: boolean }>();
  return {
    tick() {
      const at = d.now();
      const live = d.pending();
      for (const key of [...said.keys()]) if (!live.some((p) => p.key === key)) said.delete(key);
      for (const p of live) {
        const waited = at - p.since;
        const s = said.get(p.key) ?? { ping: false, alert: false };
        said.set(p.key, s);
        const name = d.nameOf(p.managerId);
        const say = notes(d.lang());
        if (waited >= WATCHDOG_ALERT_MS && !s.alert) {
          s.alert = s.ping = true; // the alert covers the ping: never both for one message in the same tick or later
          const cause = causeOf(d.managers().find((m) => m.id === p.managerId));
          d.push({ kind: "other", text: say.alert(name, cause, d.doing(p.managerId), waited), urgent: true, why: "answer" });
          d.log(`bug: owner message to ${p.managerId} unanswered after ${Math.round(waited / 60_000)} min (${cause})`);
        } else if (waited >= WATCHDOG_PING_MS && !s.ping) {
          s.ping = true;
          d.push({ kind: "other", text: say.ping(name, d.doing(p.managerId), waited), urgent: true, why: "answer" });
        }
      }
    },
  };
}
