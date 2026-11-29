import { isOurLink, linkDir } from "../install/live.link.ts";
import { agentCli } from "../policy/policy.cli.command.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

/** Doctor warning (never a failure) when agents get the absolute path because `claude-manager` is not on PATH. */
export function pathHint(cli: string = agentCli(), linked: boolean = isOurLink(), dir: string = linkDir()): DoctorCheck[] {
  if (cli === "claude-manager") return [];
  const fix = linked ? `Fix: add to your shell profile: export PATH="${dir}:$PATH"` : fixRun("claude-manager install");
  return [{ ok: "warn", label: `claude-manager is not on PATH for agents; they will use ${cli}. Install does not edit shell profiles. ${fix}` }];
}
