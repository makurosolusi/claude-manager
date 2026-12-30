import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { realOf } from "../claude/claude.installs.ts";
import type { ClaudeStatus } from "../host/claude.version.host.ts";
import { hostCall } from "../host/host.client.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

// Doctor runs in the owner's shell; the host runs with the PATH the service was installed with, so the two can find a
// different `claude` (the stale-banner case: doctor OK, chats on an old binary). This line names the host's binary.


/** The host's binary against the one this shell resolves; null when they agree (the Claude Code section shows the version). */
export function compareHostClaude(host: Pick<ClaudeStatus, "path" | "version" | "error" | "checkedAt">, own: string | null): DoctorCheck | null {
  if (host.error) return { ok: "warn", label: `the host could not read its Claude Code version (${host.error}); press Re-check in Settings › Claude` };
  if (!host.checkedAt) return { ok: "warn", label: "the host is still checking its Claude Code; run doctor again in a moment" };
  if (!host.path) return { ok: false, label: `the host finds no Claude Code. ${fixRun("claude-manager config set claudePath <path>")}` };
  const path = own; // named so the guide's example check reads the hint as `config set claudePath <path>`
  if (path && realOf(path) !== realOf(host.path)) {
    return { ok: "warn", label: `chats run ${host.path} (${host.version ?? "version unknown"}), but this shell finds ${path}: the service keeps the PATH it was installed with. ${fixRun(`claude-manager config set claudePath ${path}`)}` };
  }
  return null;
}

/** Asks the running host which `claude` it spawns: a line only when it differs or fails (a failed call says why). */
export async function checkHostClaude(): Promise<DoctorCheck[]> {
  const own = resolveClaudeBin(true);
  try {
    const line = compareHostClaude(await hostCall<ClaudeStatus>({ verb: "claude.status", args: {} }), own.found ? own.path : null);
    return line ? [line] : [];
  } catch (err) {
    return [{ ok: "warn", label: `could not ask the host which Claude Code it runs: ${(err as Error).message}` }];
  }
}
