import { basename, resolve } from "node:path";
import { loadState, readPid } from "../host/host.state.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { listDashboards } from "../server/dashboard.registry.ts";
import type { ProcRow } from "../server/machine.types.ts";
import { classifyProcesses, type ClassifyCtx } from "./process.classify.ts";
import { listPsRows, type PsRow } from "./process.scan.ts";

// The I/O half of PLAN/18 §6: reads what classification needs (host pid, records, dashboards, binary) and runs `ps`.

/** One read for the ctx; a failure is logged and gives `fallback`, so the scan works with the host down or state.json broken. */
function readOr<T>(what: string, read: () => T, fallback: T): T {
  try {
    return read();
  } catch (err) {
    console.warn(`machine: process scan: ${what} left out: ${(err as Error).message}`);
    return fallback;
  }
}

/** This process, the host, manager records, dashboards and the live binary, read without writing anything. */
export function scanContext(now = Date.now()): ClassifyCtx {
  const installed = basename(process.execPath).startsWith("bun") ? [] : [process.execPath];
  return {
    selfPid: process.pid, selfPpid: process.ppid, now,
    hostPid: readOr("host.pid", readPid, null),
    // loadState only reads; recovery (moving a broken file aside) belongs to the host.
    records: readOr("manager records", () => loadState().managers.map((m) => ({ id: m.id, pid: m.pid, status: m.status })), []),
    // ponytail: listDashboards drops junk entry files in our own run dir, as the orphan tick already does.
    dashboards: readOr("dashboard registry", () => listDashboards().map((d) => ({ pid: d.pid, port: d.port })), []),
    liveBin: liveBinPath(),
    roots: [resolve(import.meta.dir, "../.."), ...installed],
  };
}

/** Injectable pieces of scanProcesses. */
export interface ScanOpts { rows?: () => Promise<PsRow[]>; ctx?: () => ClassifyCtx }

async function psRows(): Promise<PsRow[]> {
  const r = await listPsRows();
  if (r.error) throw new Error(r.error);
  return r.rows;
}

/** Fresh `ps` scan, classified. Throws (with context) when `ps` fails; an unsupported platform gives []. */
export async function scanProcesses({ rows = psRows, ctx = scanContext }: ScanOpts = {}): Promise<ProcRow[]> {
  const list = await rows();
  return classifyProcesses(list, ctx());
}
