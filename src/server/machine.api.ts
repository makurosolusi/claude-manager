import type { Database } from "bun:sqlite";
import { basename, resolve } from "node:path";
import { classify, type ClaudeSummary, type ClassifyContext, type Orphan } from "../machine/orphans.ts";
import { listProcesses, type ScanResult } from "../machine/process.scan.ts";
import { fail, trim } from "./policy.api.ts";

const MACHINE_PATH = "/api/machine/processes";
const METHOD_NOT_ALLOWED = 405;
/** A scan is reused for this long, so polling clients don't fork `ps` on every refresh. */
export const MACHINE_CACHE_MS = 10_000;

/** GET /api/machine/processes. */
export interface MachineResponse {
  supported: boolean;
  orphans: Orphan[];
  claude: ClaudeSummary;
  totals: { orphans: number; orphanRssMb: number };
  scannedAt: string;
  error?: string;
}

/** True for the machine paths. */
export const isMachinePath = (pathname: string) => trim(pathname) === MACHINE_PATH;

/** This process, its parent and the paths a stray bun must mention to count as ours (checkout; the compiled binary when not running under bun). */
export function selfContext(): ClassifyContext {
  const installed = basename(process.execPath).startsWith("bun") ? [] : [process.execPath];
  return { selfPid: process.pid, selfPpid: process.ppid, roots: [resolve(import.meta.dir, "../.."), ...installed] };
}

/** Injectable pieces so tests don't run `ps` or wait on the clock. */
export interface ScannerDeps {
  scan?: () => Promise<ScanResult>;
  now?: () => number;
  ctx?: () => ClassifyContext;
  ttlMs?: number;
}

/** A scan function that caches its answer (and a scan in flight) for `ttlMs`. */
export function createMachineScanner({ scan = listProcesses, now = Date.now, ctx = selfContext, ttlMs = MACHINE_CACHE_MS }: ScannerDeps = {}): () => Promise<MachineResponse> {
  let cached: { at: number; value: Promise<MachineResponse> } | undefined;
  const run = async (at: number): Promise<MachineResponse> => {
    const r = await scan();
    const scannedAt = new Date(at).toISOString();
    return { supported: r.supported, ...classify(r.procs, ctx()), scannedAt, ...(r.error ? { error: r.error } : {}) };
  };
  return () => {
    const t = now();
    if (!cached || t - cached.at >= ttlMs || t < cached.at) cached = { at: t, value: run(t) };
    return cached.value;
  };
}

const defaultScanner = createMachineScanner();

/** GET /api/machine/processes (read-only, works in read-only mode); other machine methods are not routed here. */
export async function routeMachineRead(_db: Database, _url: URL, scanner: () => Promise<MachineResponse> = defaultScanner): Promise<Response> {
  return Response.json(await scanner(), { headers: { "Cache-Control": "no-store" } });
}

/** No machine route writes; the Host guard already answers 405, this keeps the module contract total. */
export const routeMachineWrite = async (): Promise<Response> => fail(METHOD_NOT_ALLOWED, "method not allowed");
