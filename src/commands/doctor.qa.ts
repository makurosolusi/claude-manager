import { classify, type ClassifyContext } from "../machine/orphans.ts";
import { scanProcesses } from "../machine/process.context.ts";
import { killTargets, type KillOpts } from "../machine/process.kill.ts";
import { listPsRows, type RowsResult } from "../machine/process.scan.ts";
import { selfContext } from "../server/machine.scanner.ts";
import { type DoctorCheck, tryFix } from "./doctor.types.ts";

/** Stops QA browsers by pid, through the Machine page's kill (fingerprint check, SIGTERM then SIGKILL); throws on any refusal. */
export async function stopQaBrowsers(pids: number[], opts: KillOpts = {}): Promise<void> {
  const rows = await (opts.scan ?? (() => scanProcesses()))();
  const targets = pids.map((pid) => ({ pid, startedAt: rows.find((r) => r.pid === pid)?.startedAt ?? "" }));
  const refused = (await killTargets(targets, opts)).filter((r) => r.outcome === "refused");
  if (refused.length) throw new Error(refused.map((r) => r.message).join("; "));
}

/**
 * QA browsers (headless Chrome with a temp or dist/qa profile) that a worker left running. One line when there are any,
 * nothing otherwise; a failed `ps` is a warn line with the reason, never silence. With `stop`, they are stopped by pid
 * and the line says so; a failed stop keeps the warning with the reason.
 */
export async function checkQaBrowsers(
  scan: () => Promise<RowsResult> = listPsRows,
  ctx: ClassifyContext = selfContext(),
  stop?: (pids: number[]) => Promise<void>,
): Promise<DoctorCheck[]> {
  const r = await scan();
  if (r.error) return [{ ok: "warn", label: `could not look for leftover QA browsers: ${r.error}` }];
  const pids = classify(r.rows, ctx).orphans.filter((o) => o.qa && o.status === "leftover").map((o) => o.pid);
  if (!pids.length) return [];
  const noun = pids.length === 1 ? "browser" : "browsers";
  const warn: DoctorCheck = { ok: "warn", label: `${pids.length} QA ${noun} left over (pid ${pids.join(", ")}). Fix: stop them on the Machine page or \`kill ${pids.join(" ")}\`` };
  return [await tryFix(warn, `stopped ${pids.length} leftover QA ${noun} (pid ${pids.join(", ")})`, stop && (() => stop(pids)))];
}
