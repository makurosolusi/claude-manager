// Build-time signing of macOS binaries: ad hoc with the stable identifier CODE_SIGN_ID instead of Bun's linker
// signature (Identifier=a.out). `install` and `update` re-sign with the per-machine identity (src/install/sign.local.ts).
import { CODE_SIGN_ID, codesignArgs, verifySigned } from "../src/install/sign.local.ts";
import { runTool } from "../src/secrets/secrets.run.ts";

/** Whether this build can and should be signed here: codesign exists only on macOS, and only darwin binaries take it. */
export function shouldSign(target: string | undefined, platform: string = process.platform): boolean {
  return platform === "darwin" && (!target || target.includes("darwin"));
}

/** Signs `file` ad hoc as CODE_SIGN_ID and checks the result; throws (failing the build) when either step fails. */
export async function signBuild(file: string, run = runTool): Promise<void> {
  const r = await run(codesignArgs(file));
  if (r.code !== 0) throw new Error(`codesign ${file} as ${CODE_SIGN_ID} failed: exit ${r.code}: ${r.err.trim()}`);
  await verifySigned(file, { run });
}
