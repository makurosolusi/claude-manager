import { existsSync } from "node:fs";
import { liveBinPath } from "../install/live.binary.ts";
import { isMachO, localIdentity } from "../install/sign.local.ts";
import { type Ran, runTool } from "../secrets/secrets.run.ts";
import type { DoctorCheck } from "./doctor.types.ts";

const CODESIGN_TIMEOUT_MS = 10_000;
const LABEL = "macOS signature";

/**
 * One line on macOS: whether the live binary carries this Mac's local code-signing identity, so privacy (TCC) grants
 * survive updates (docs/signing.md). Nothing elsewhere, or when the live binary is not a Mach-O file (a dev script).
 */
export async function checkSignature(
  bin: string = liveBinPath(),
  platform: string = process.platform,
  run: (cmd: string[]) => Promise<Ran> = (cmd) => runTool(cmd, "", CODESIGN_TIMEOUT_MS),
  identity: () => Promise<{ sha1: string } | null> = localIdentity,
): Promise<DoctorCheck[]> {
  if (platform !== "darwin" || !existsSync(bin) || !isMachO(bin)) return [];
  const r = await run(["codesign", "-d", "-r-", bin]);
  if (r.code !== 0) return [{ ok: "warn", label: `${LABEL}: codesign could not read ${bin} (exit ${r.code})` }];
  const id = await identity();
  if (id && r.out.concat(r.err).toLowerCase().includes(`certificate leaf = h"${id.sha1.toLowerCase()}"`)) {
    return [{ ok: true, label: `${LABEL}: stable local identity; privacy grants survive updates` }];
  }
  return [{ ok: "warn", label: `${LABEL}: not the stable local identity (ad hoc), so privacy grants reset on each update. Fix: the next "claude-manager update" re-signs it; run it while you are logged in to this Mac's desktop` }];
}
