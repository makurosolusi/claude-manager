import type { Database } from "bun:sqlite";
import type { HostSample } from "../tasks/tasks.usual.ts";
import { usualOf, type UsualByKind } from "../tasks/tasks.usual.kind.ts";
import { requestCost } from "./request.cost.ts";

/** What the host's samples took and cost, per kind; where a price is recorded never reaches the page. */
export const usualRequests = (db: Database, r: { samples: HostSample[] }): { usual: UsualByKind } =>
  ({ usual: usualOf(r.samples.map(({ costRefs, ...s }) => { const cost = costRefs && requestCost(db, costRefs); return cost ? { ...s, usd: cost.usd } : s; })) });
