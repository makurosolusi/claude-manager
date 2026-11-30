import { isCapability } from "./policy.presets.ts";
import { parseSleep } from "./policy.sleep.ts";
import type { PolicySnapshot } from "./policy.types.ts";

// Snapshot parsing for the hook (split from policy.eval.ts for file size).

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/** `extraPaths`: row → [{glob, re}], each `re` a valid regex source. */
function assertExtraPaths(v: unknown): void {
  if (v === undefined) return;
  const ok = isRecord(v) && Object.values(v).every((list) => Array.isArray(list) && list.every((e) => isRecord(e) && typeof e.glob === "string" && typeof e.re === "string"));
  if (!ok) throw new Error("policy snapshot: bad extraPaths");
  for (const list of Object.values(v) as { re: string }[][]) for (const e of list) new RegExp(e.re); // a bad source throws here, not mid-decide
}

/** Parses policy.compiled.json text; throws with the failing field so the hook can fail open (§3). */
export function parseSnapshot(text: string): PolicySnapshot {
  const s: unknown = JSON.parse(text);
  if (!isRecord(s) || s.version !== 2) throw new Error("policy snapshot: unsupported version");
  if (typeof s.compiledBy !== "string" || typeof s.configSha !== "string") throw new Error("policy snapshot: bad compiledBy/configSha");
  if (!isRecord(s.matrix) || !Object.values(s.matrix).every(isRecord)) throw new Error("policy snapshot: bad matrix");
  if (!isStrings(s.testCommands)) throw new Error("policy snapshot: bad testCommands");
  if (s.projectDir !== undefined && typeof s.projectDir !== "string") throw new Error("policy snapshot: bad projectDir");
  if (s.mainUsesAgentRow !== undefined && typeof s.mainUsesAgentRow !== "boolean") throw new Error("policy snapshot: bad mainUsesAgentRow");
  if (s.workersAskManager !== undefined && typeof s.workersAskManager !== "boolean") throw new Error("policy snapshot: bad workersAskManager");
  if (s.handbackGuard !== undefined && typeof s.handbackGuard !== "boolean") throw new Error("policy snapshot: bad handbackGuard");
  assertExtraPaths(s.extraPaths);
  const d = s.delegate;
  if (!isRecord(d) || !Array.isArray(d.caps) || !d.caps.every(isCapability) || typeof d.maxTtlMin !== "number") {
    throw new Error("policy snapshot: bad delegate");
  }
  return { ...s, sleep: parseSleep(s.sleep) } as unknown as PolicySnapshot;
}
