import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";

/** Owner settings for nodes, saved under `nodes` in config.json. */
export interface NodesSettings {
  /** Minutes before an unread blocker, approval or alert on a node escalates to a notification; null = never. */
  escalateAfterMin: number | null;
}

/** Max principal-to-node messages per node per hour (`nodes send`). */
export const NODE_SENDS_PER_HOUR = 30;
export const NODES_DEFAULTS: NodesSettings = { escalateAfterMin: 30 };
const MINUTES_PER_DAY = 1440;
/** Inclusive [min, max] per numeric key. */
export const NODES_RANGES = { escalateAfterMin: [5, MINUTES_PER_DAY] } as const;

const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** The effective nodes settings: a saved value outside its range reads as the default. */
export function nodesSettings(c: Config): NodesSettings {
  const raw = c.nodes ?? {};
  return {
    escalateAfterMin: inRange(raw.escalateAfterMin, NODES_RANGES.escalateAfterMin) ? raw.escalateAfterMin : NODES_DEFAULTS.escalateAfterMin,
  };
}

/** Settings table rows for `config list|get|set`; it is owner-only because they gate what an agent can send or wake. */
export const NODE_SETTINGS: readonly Setting[] = [
  { key: "nodes.escalateAfterMin", type: "int", range: NODES_RANGES.escalateAfterMin, nullable: true, default: NODES_DEFAULTS.escalateAfterMin, summary: "Minutes before an unread node blocker, approval or alert sends you a notification (none = off)", applies: "host restart", ownerOnly: "the dashboard", get: (c) => nodesSettings(c).escalateAfterMin },
];
