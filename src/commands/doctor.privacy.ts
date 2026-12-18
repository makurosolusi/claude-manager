import { homedir } from "node:os";
import { basename } from "node:path";
import { hostCall } from "../host/host.client.ts";
import type { AreaState } from "../host/host.verbs.types.ts";
import { openedFolders } from "../claude/projects.opened.ts";
import { AREAS, areaOf, areaPath, type Area } from "../storage/path.areas.ts";
import type { DoctorCheck } from "./doctor.types.ts";

// Doctor's macOS privacy (TCC) lines: one state per protected area as the HOST measures it (a probe from Terminal would be
// Terminal's, not ours), the registered projects inside those folders, and a prompt still waiting in the system log.
// Never reads the TCC database. Without `--privacy` nothing is probed (listing a folder can raise the prompt): the host
// reports what it already learned.

/** `log show` may take seconds; it is killed after this. */
export const LOG_SHOW_TIMEOUT_MS = 8_000;
/** The host probes up to three folders at 2 s each. */
const PROBE_CALL_TIMEOUT_MS = 15_000;
const LOG_PREDICATE = 'subsystem == "com.apple.TCC" AND (eventMessage BEGINSWITH "AUTHREQ_PROMPTING" OR eventMessage BEGINSWITH "AUTHREQ_RESULT")';
const OUR_NAME = "claude-manager";

type Areas = Record<Area, AreaState>;

export interface PrivacyDeps {
  platform?: string;
  /** `--privacy`: ask the host to probe the folders (may raise the macOS prompt); otherwise it only reports. */
  probe: boolean;
  /** The host's states; throws when the host does not answer. */
  areas?: (probe: boolean) => Promise<Areas>;
  /** Paths of the registered projects. */
  projects?: () => string[];
  /** The ndjson of `log show` for the last 30 minutes; null when it could not run in time. */
  logShow?: () => Promise<string | null>;
  home?: string;
}

const NAME: Record<Area, string> = { documents: "Documents", desktop: "Desktop", downloads: "Downloads" };

/** The lines of a TCC log that are a prompt of ours with no result yet (matched by msgID). */
export function pendingPrompts(ndjson: string, name = OUR_NAME): number {
  const open = new Set<string>();
  for (const line of ndjson.split("\n")) {
    if (!line.includes(name)) continue;
    let msg: string;
    try {
      msg = String((JSON.parse(line) as { eventMessage?: unknown }).eventMessage ?? "");
    } catch {
      continue; // `log show` prints a header or a truncated last line; it is not an event
    }
    const id = /msgID=([\w.:-]+)/.exec(msg)?.[1];
    if (!id) continue;
    if (msg.startsWith("AUTHREQ_PROMPTING")) open.add(id);
    else if (msg.startsWith("AUTHREQ_RESULT")) open.delete(id);
  }
  return open.size;
}

/** Runs `log show` asynchronously and kills it after LOG_SHOW_TIMEOUT_MS; null on a timeout or a failure. */
export async function runLogShow(): Promise<string | null> {
  const p = Bun.spawn(["log", "show", "--last", "30m", "--style", "ndjson", "--predicate", LOG_PREDICATE], { stdout: "pipe", stderr: "ignore", env: process.env }); // env is explicit: Bun looks the program up on the PATH given here (a test's fake `log` is found)
  const timer = setTimeout(() => p.kill(), LOG_SHOW_TIMEOUT_MS);
  try {
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return code === 0 ? out : null;
  } finally {
    clearTimeout(timer);
  }
}

/** The fix for a project inside a protected folder, with existing verbs only. */
export const moveFix = (p: string): string => `mv "${p}" ~/projects/ && claude-manager projects add ~/projects/${basename(p)} && claude-manager projects hide "${p}"`;

const stateLine = (area: Area, s: AreaState): DoctorCheck => {
  const folder = `~/${NAME[area]}`;
  if (s === "granted") return { ok: true, label: `macOS privacy: ${folder} is allowed for claude-manager` };
  if (s === "denied") return { ok: false, label: `macOS privacy: ${folder} is denied. Fix: System Settings > Privacy & Security > Files and Folders, switch ${OUR_NAME} on, or keep projects in ~/projects` };
  if (s === "undecided") return { ok: "warn", label: `macOS privacy: ${folder} is not answering (undecided); a prompt may be waiting. Fix: click Allow on this Mac, then run "claude-manager doctor --privacy"` };
  return { ok: true, label: `macOS privacy: ${folder} not checked yet (run "claude-manager doctor --privacy" to ask the host)` };
};

/** The privacy checks; empty off macOS. Every failure to measure is a line, never a throw. */
export async function checkPrivacy(d: PrivacyDeps): Promise<DoctorCheck[]> {
  if ((d.platform ?? process.platform) !== "darwin") return [];
  const out: DoctorCheck[] = [];
  const home = d.home ?? homedir();
  const ask = d.areas ?? (async (probe) => (await hostCall<{ areas: Areas }>({ verb: probe ? "fs.probe" : "fs.areas", args: {} }, { timeoutMs: PROBE_CALL_TIMEOUT_MS })).areas);
  try {
    const areas = await ask(d.probe);
    for (const a of AREAS) out.push(stateLine(a, areas[a] ?? "unchecked"));
  } catch (err) {
    out.push({ ok: "warn", label: `macOS privacy: the host could not report the folder states (${(err as Error).message}). Fix: run "claude-manager host start"` });
  }
  for (const p of (d.projects ?? (() => openedFolders().map((f) => f.path)))()) {
    const area = areaOf(p, home);
    if (area) out.push({ ok: "warn", label: `project ${p} is inside ~/${NAME[area]} (${areaPath(area, home)}), where macOS asks permission and can stall it. Fix: ${moveFix(p)}` });
  }
  // No log (log(1) missing, killed, denied) is no information, not a failed check: the state lines above still stand.
  const log = await (d.logShow ?? runLogShow)().catch(() => null);
  if (log && pendingPrompts(log) > 0) out.push({ ok: "warn", label: `macOS is waiting for an answer to a ${OUR_NAME} privacy prompt. Fix: click Allow on this Mac (or in System Settings > Privacy & Security)` });
  return out;
}
