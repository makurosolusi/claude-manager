import { statSync } from "node:fs";
import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import { pingHost } from "../host/host.client.ts";
import { hostDir, hostSockPath } from "../host/host.paths.ts";
import { loadState, readPid, removePidIf } from "../host/host.state.ts";
import { vaultSize } from "../host/vault.ts";
import { bindAddresses, isLoopbackBind } from "../server/access.guard.ts";
import { isPublicAddress } from "../server/dashboard.reach.ts";
import { listDevices } from "../server/devices.store.ts";
import { readTcc, tccMessage, tccPendingMessage } from "../service/service.manager.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { checkHostClaude } from "./doctor.claude.host.ts";
import { type DoctorCheck, fixRun, tryFix } from "./doctor.types.ts";

const MIB = 1024 * 1024;
const MODE_MASK = 0o777;

/** Mode of an existing path, or null when it does not exist. */
const modeOf = (path: string): number | null => {
  const st = statSync(path, { throwIfNoEntry: false });
  return st ? st.mode & MODE_MASK : null;
};

/** POSIX modes of the host dir and socket. Windows has none to check (stat of a socket there even fails with EACCES). */
function checkModes(): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  if (process.platform === "win32") return out;
  const dir = modeOf(hostDir());
  if (dir !== null && dir !== 0o700) out.push({ ok: false, label: `host dir ${hostDir()} is mode ${dir.toString(8)}, expected 700. ${fixRun(`chmod 700 ${hostDir()}`)}` });
  const sock = modeOf(hostSockPath());
  if (sock !== null && sock !== 0o600) {
    out.push({ ok: false, label: `host socket ${hostSockPath()} is mode ${sock.toString(8)}, expected 600; the host recreates it on its next start. ${fixRun("claude-manager host stop")}` });
  }
  return out;
}

/** Warns when the dashboard is bound to a public address with no proxy name configured: plain http, reachable from the internet. */
export function checkPublicBind(config: Config): DoctorCheck[] {
  const { dashboardHost: bind, allowedHosts } = managersSettings(config).settings;
  const exposed = isLoopbackBind(bind) || allowedHosts.length > 0 ? [] : bindAddresses(bind).filter(isPublicAddress);
  if (exposed.length === 0) return [];
  return [{
    ok: "warn",
    label: `dashboard is bound to public address ${exposed[0]} over plain http. Fix: bind 127.0.0.1 (dashboardHost) and put Caddy in front with its name in allowedHosts, or reach it with ssh -L (the dashboard's open command prints it)`,
  }];
}

const CORRUPT_STATE = "host state is corrupt: the host renames it to state.json.corrupt-<ts> on next start";

/**
 * Doctor section for the manager host: running or not, private modes, stale pid, vault size, the policy guard
 * and the phone hint. With no managers it is the host line plus any failures. Never throws: a failure is a FAIL line.
 */
export async function checkHost(config: Config, fix = false): Promise<DoctorCheck[]> {
  try {
    return await hostChecks(config, fix);
  } catch (err) {
    return [{ ok: false, label: `host check failed: ${(err as Error).message}. ${fixRun("CLAUDE_MANAGER_DEBUG=1 claude-manager doctor")}` }];
  }
}

/** Host managers count; a corrupt state file is a FAIL line with the fix instead of a throw. */
function stateManagers(out: DoctorCheck[]): number {
  try {
    return loadState().managers.length;
  } catch (err) {
    out.push({ ok: false, label: `${CORRUPT_STATE} (${(err as Error).message}). ${fixRun("claude-manager host start")}` });
    return 0;
  }
}

async function hostChecks(config: Config, fix: boolean): Promise<DoctorCheck[]> {
  const live = await pingHost({ timeoutMs: 1000 });
  const out: DoctorCheck[] = [
    live
      ? { ok: true, label: `host running (pid ${live.pid}, ${live.managers} manager${live.managers === 1 ? "" : "s"})` }
      : { ok: true, label: "host not running (starts on demand with claude-manager run)" },
    ...checkModes(),
    ...checkPublicBind(config),
    ...(live ? await checkHostClaude() : []),
  ];
  const pid = readPid();
  if (!live && pid !== null && !pidAlive(pid)) {
    const warn: DoctorCheck = { ok: "warn", label: `stale host.pid (pid ${pid} is gone); starting the host cleans it up. ${fixRun("claude-manager host start")}` };
    out.push(await tryFix(warn, `removed stale host.pid (pid ${pid} is gone)`, fix ? () => removePidIf(pid) : undefined));
  }
  const managers = stateManagers(out);
  if (managers === 0) return out;
  const vault = vaultSize();
  if (vault.sessions > 0) out.push({ ok: true, label: `vault: ${vault.sessions} session${vault.sessions === 1 ? "" : "s"}, ${(vault.bytes / MIB).toFixed(1)} MiB` });
  const bind = managersSettings(config).settings.dashboardHost;
  if (!isLoopbackBind(bind) && listDevices().length === 0) {
    out.push({ ok: true, label: `dashboard binds ${bind} but no phone is paired; to pair one, run "claude-manager devices pair"` });
  }
  return out;
}

/** The dashboard service's last Documents-folder probe (macOS only); silent when fine or never recorded. */
export function checkDocumentsAccess(platform: string = process.platform): DoctorCheck[] {
  const state = platform === "darwin" ? readTcc() : null;
  if (state === "blocked") return [{ ok: false, label: `${tccMessage()} Fix: grant access, then run "claude-manager service restart"` }];
  if (state === "pending") return [{ ok: "warn", label: tccPendingMessage() }];
  return [];
}
