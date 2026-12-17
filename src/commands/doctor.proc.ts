import { type ProcEnv, psMissing, realProcEnv } from "../system/proc.info.ts";
import type { DoctorCheck } from "./doctor.types.ts";

/** Warning (never a failure) on Linux without `ps`: claude-manager reads /proc instead. Silent when `ps` exists or off Linux. */
export function checkPs(env: ProcEnv = realProcEnv): DoctorCheck[] {
  if (!psMissing(env)) return [];
  return [{ ok: "warn", label: "ps not found; using /proc. Fix: sudo apt install procps" }];
}
