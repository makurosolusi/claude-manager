import { CliError } from "../cli.error.ts";
import { appendDecision, reasonProblem } from "../policy/decisions.log.ts";

/** Who the decision log shows as the one that ran the full suite. */
const WORKER = "test --full";

/** CI sets CI=true (or 1); that alone allows the full suite. */
export const inCi = (env: NodeJS.ProcessEnv = process.env): boolean => env.CI === "true" || env.CI === "1";

/**
 * Lets a `--full` run go ahead: in CI, or with `--owner-approved "<reason>"` (the owner said yes to the one-line ask;
 * the reason is recorded in the decision log). Otherwise refuses with the exact question to put to the owner.
 */
export function allowFull(project: string, approvedReason: string | undefined, env: NodeJS.ProcessEnv = process.env, logPath?: string): "ci" | "owner" {
  if (inCi(env)) return "ci";
  if (approvedReason === undefined) {
    throw new CliError(
      "test --full is refused: the full suite runs only in CI (CI=true) or when the owner agrees.\n" +
      'Ask the owner: "May I run the full suite? Reason: <why a targeted run is not enough>".\n' +
      'If they say yes, run: claude-manager test --full --owner-approved "<that reason>".\n' +
      "Otherwise run `claude-manager test --changed`.",
    );
  }
  const why = reasonProblem(approvedReason);
  if (why) throw new CliError(`test --full --owner-approved: ${why}`);
  appendDecision({
    project, worker: WORKER, decision: "granted", reason: approvedReason, summary: "ran the full test suite on the owner's approval",
    riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" },
  }, new Date(), logPath);
  return "owner";
}
