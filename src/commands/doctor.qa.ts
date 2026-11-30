import { classify, type ClassifyContext } from "../machine/orphans.ts";
import { listPsRows, type RowsResult } from "../machine/process.scan.ts";
import { selfContext } from "../server/machine.scanner.ts";
import type { DoctorCheck } from "./doctor.types.ts";

/**
 * Warns about QA browsers (headless Chrome with a temp or dist/qa profile) that a worker left running. One line when there
 * are any, nothing otherwise; a failed `ps` is a warn line with the reason, never silence.
 */
export async function checkQaBrowsers(scan: () => Promise<RowsResult> = listPsRows, ctx: ClassifyContext = selfContext()): Promise<DoctorCheck[]> {
  const r = await scan();
  if (r.error) return [{ ok: "warn", label: `could not look for leftover QA browsers: ${r.error}` }];
  const pids = classify(r.rows, ctx).orphans.filter((o) => o.qa && o.status === "leftover").map((o) => o.pid);
  if (!pids.length) return [];
  return [{ ok: "warn", label: `${pids.length} QA ${pids.length === 1 ? "browser" : "browsers"} left over (pid ${pids.join(", ")}). Fix: stop them on the Machine page or \`kill ${pids.join(" ")}\`` }];
}
