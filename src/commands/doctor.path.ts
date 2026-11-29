import { agentCli } from "../policy/policy.cli.command.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

/** Doctor warning (never a failure) when agents get the absolute path because `claude-manager` is not on PATH. */
export function pathHint(cli: string = agentCli()): DoctorCheck[] {
  if (cli === "claude-manager") return [];
  return [{ ok: "warn", label: `claude-manager is not on PATH for agents; they will use ${cli}. Install does not edit shell profiles. ${fixRun(`ln -s ${cli} /usr/local/bin/claude-manager`)}` }];
}
