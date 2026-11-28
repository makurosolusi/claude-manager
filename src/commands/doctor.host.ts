import { statSync } from "node:fs";
import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import { pingHost } from "../host/host.client.ts";
import { hostDir, hostSockPath } from "../host/host.paths.ts";
import { loadState, readPid } from "../host/host.state.ts";
import { vaultSize } from "../host/vault.ts";
import { isLoopbackBind } from "../server/access.guard.ts";
import { listDevices } from "../server/devices.store.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import type { RoutingCheck } from "./doctor.routing.ts";

const MIB = 1024 * 1024;
const MODE_MASK = 0o777;

/** Mode of an existing path, or null when it does not exist. */
const modeOf = (path: string): number | null => {
  const st = statSync(path, { throwIfNoEntry: false });
  return st ? st.mode & MODE_MASK : null;
};

function checkModes(): RoutingCheck[] {
  const out: RoutingCheck[] = [];
  const dir = modeOf(hostDir());
  if (dir !== null && dir !== 0o700) out.push({ ok: false, label: `host dir ${hostDir()} is mode ${dir.toString(8)}, expected 700. Fix: chmod 700 ${hostDir()}` });
  const sock = modeOf(hostSockPath());
  if (sock !== null && sock !== 0o600) out.push({ ok: false, label: `host socket ${hostSockPath()} is mode ${sock.toString(8)}, expected 600. Fix: stop the host (claude-manager host stop) and start it again` });
  return out;
}

const CORRUPT_STATE = "host state is corrupt: the host renames it to state.json.corrupt-<ts> on next start; run claude-manager host start";

/**
 * Doctor section for the manager host: running or not, private modes, stale pid, vault size, the double-writer guard
 * and the phone hint. With no managers it is the host line plus any failures. Never throws: a failure is a FAIL line.
 */
export async function checkHost(config: Config, policyInstalled: boolean): Promise<RoutingCheck[]> {
  try {
    return await hostChecks(config, policyInstalled);
  } catch (err) {
    return [{ ok: false, label: `host check failed: ${(err as Error).message}` }];
  }
}

/** Host managers count; a corrupt state file is a FAIL line with the fix instead of a throw. */
function stateManagers(out: RoutingCheck[]): number {
  try {
    return loadState().managers.length;
  } catch (err) {
    out.push({ ok: false, label: `${CORRUPT_STATE} (${(err as Error).message})` });
    return 0;
  }
}

async function hostChecks(config: Config, policyInstalled: boolean): Promise<RoutingCheck[]> {
  const live = await pingHost({ timeoutMs: 1000 });
  const out: RoutingCheck[] = [
    live
      ? { ok: true, label: `host running (pid ${live.pid}, ${live.managers} manager${live.managers === 1 ? "" : "s"})` }
      : { ok: true, label: "host not running (starts on demand with claude-manager run)" },
    ...checkModes(),
  ];
  const pid = readPid();
  if (!live && pid !== null && !pidAlive(pid)) {
    out.push({ ok: "warn", label: `stale host.pid (pid ${pid} is gone). Fix: claude-manager host start (cleans it up)` });
  }
  const managers = stateManagers(out);
  if (managers === 0) return out;
  const vault = vaultSize();
  if (vault.sessions > 0) out.push({ ok: true, label: `vault: ${vault.sessions} session${vault.sessions === 1 ? "" : "s"}, ${(vault.bytes / MIB).toFixed(1)} MiB` });
  if (!policyInstalled) out.push({ ok: "warn", label: "double-writer guard is off: run claude-manager policy apply" });
  const bind = managersSettings(config).settings.dashboardHost;
  if (!isLoopbackBind(bind) && listDevices().length === 0) {
    out.push({ ok: true, label: `dashboard binds ${bind} but no phone is paired: run claude-manager devices pair` });
  }
  return out;
}
