import { SLEEP_NO_END } from "../policy/policy.sleep.constants.ts";
import type { EventKind } from "../events/events.log.ts";
import type { Config } from "./config.store.ts";

// Which app events a config change deserves: owner sleep, preset, worker cells and budget limits. Pure; applyConfig appends them.

export interface ConfigEvent { kind: EventKind; project: string | null; detail: string }

const MAX_LISTED = 5;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** "row.cap old->new" for every cell that differs, at most MAX_LISTED, then "+N more". */
function cellDiff(a: Config["policy"], b: Config["policy"]): string[] {
  const before: Record<string, Record<string, string | undefined>> = a?.overrides ?? {};
  const after: Record<string, Record<string, string | undefined>> = b?.overrides ?? {};
  const out: string[] = [];
  for (const row of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const x = before[row] ?? {};
    const y = after[row] ?? {};
    for (const cap of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (x[cap] !== y[cap]) out.push(`${row}.${cap} ${x[cap] ?? "unset"}->${y[cap] ?? "unset"}`);
    }
  }
  return out.length > MAX_LISTED ? [...out.slice(0, MAX_LISTED), `+${out.length - MAX_LISTED} more`] : out;
}

/** The events for going from `prev` to `next`; empty when nothing the managers should hear about changed. */
export function configEvents(prev: Config, next: Config): ConfigEvent[] {
  const out: ConfigEvent[] = [];
  const s0 = prev.policy?.sleep;
  const s1 = next.policy?.sleep;
  if (!s0 && s1) out.push({ kind: "sleep.on", project: null, detail: s1.until === SLEEP_NO_END ? "until you wake it" : `until ${s1.until}` });
  else if (s0 && !s1) out.push({ kind: "sleep.off", project: null, detail: "" });
  const p0 = prev.policy?.presets?.active?.id;
  const p1 = next.policy?.presets?.active?.id;
  if (p0 !== p1) out.push({ kind: "preset.changed", project: null, detail: `${p0 ?? "none"} -> ${p1 ?? "none"}` });
  const cells = cellDiff(prev.policy, next.policy);
  if (cells.length) out.push({ kind: "cells.changed", project: null, detail: cells.join(", ") });
  const b0 = prev.smart?.budget;
  const b1 = next.smart?.budget;
  if (!same(b0, b1)) {
    const parts: string[] = (["dailyUsd", "weeklyUsd"] as const).filter((k) => b0?.[k] !== b1?.[k]).map((k) => `${k.replace("Usd", "")} ${b0?.[k] ?? "unset"}->${b1?.[k] ?? "unset"}`);
    if (!same(b0?.perManager, b1?.perManager)) parts.push("per-manager limits");
    if (b0?.enabled !== b1?.enabled) parts.push(`enabled ${b0?.enabled ?? "unset"}->${b1?.enabled ?? "unset"}`);
    if (parts.length) out.push({ kind: "budget.level", project: null, detail: `limits ${parts.join(", ")}` });
  }
  return out;
}
