import type { ClaimCheck, ReportStatus, RiskLevel } from "./verify.types.ts";
import { SPOT_RATE } from "./verify.types.ts";

// Risk class and the "needs verification" rule (plan §4, narrowed by critic item 2 and calibration §11): high risk only
// on path segments and dangerous commands, never on brief words. Pure.

type Rule = { reason: string; re: RegExp };

/** High-risk paths: matched against the edited path with `/` separators. */
const PATH_RULES: Rule[] = [
  { reason: "auth", re: /(?:^|\/)auth\// },
  { reason: "data", re: /\.sql$|(?:^|\/)migrations\// },
  { reason: "secrets", re: /(?:^|\/)\.env[^/]*$|\.pem$|\.key$|credentials[^/]*$|(?:^|\/)(?:vault|secrets?)\// },
  { reason: "release", re: /(?:^|\/)\.github\/workflows\// },
];

/** High-risk commands; `rm -rf` is handled apart (its target decides). */
const COMMAND_RULES: Rule[] = [
  { reason: "data", re: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b|\bDELETE\s+FROM\b|\bALTER\s+TABLE\b/i },
  { reason: "data", re: /\breset\s+--hard\b|\bpush\b[^|;&\n]*\s(?:--force(?:-with-lease)?|-f)\b/ },
  // `git -C <dir> push` too; `git tag` alone, `-l` and `--list` only list tags.
  { reason: "release", re: /\bgit\s+(?:-C\s+\S+\s+)?(?:push\b|tag\b(?!\s*(?:$|[;&|]|-l\b|--list\b)))|\bnpm\s+publish\b|\bgh\s+release\b/ },
];

/** An `rm -rf` target that is scratch space; anything else makes the command high risk (calibration §11). */
/** Anchored: a target under a temp root, or one whose last segment is exactly a scratch dir (`~/data/build-old` is not). */
const SCRATCH_ROOT = /^(?:\$\{?TMPDIR\}?(?:\/|$)|\$\(mktemp\b|\/tmp(?:\/|$)|\/private\/tmp(?:\/|$)|\/var\/folders\/)/;
const SCRATCH_DIR = /(?:^|\/)(?:tmp|node_modules|dist|build|\.?cache|\.scratch)\/?$/;
const isScratch = (t: string) => {
  const p = t.replace(/^["']|["']$/g, "");
  return SCRATCH_ROOT.test(p) || SCRATCH_DIR.test(p);
};
const RM_RF = /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*|-r\s+-f|-f\s+-r)\s+([^;&|\n]+)/g;

/** True when some `rm -rf` in `cmd` removes a target outside scratch space. */
export function riskyRemove(cmd: string): boolean {
  for (const m of cmd.matchAll(RM_RF)) {
    const targets = m[1]!.trim().split(/\s+/).filter((t) => t && !t.startsWith("-"));
    if (targets.some((t) => !isScratch(t))) return true;
  }
  return false;
}

/** The risk of a report from what the worker edited (Bash writes included, verify.match `editsOf`) and ran: `high` with the distinct reasons, else `low`. */
export function classifyRisk(files: string[], commands: string[]): { level: RiskLevel; reasons: string[] } {
  const reasons = new Set<string>();
  for (const f of files) for (const r of PATH_RULES) if (r.re.test(f.replace(/\\/g, "/"))) reasons.add(r.reason);
  for (const c of commands) {
    for (const r of COMMAND_RULES) if (r.re.test(c)) reasons.add(r.reason);
    if (riskyRemove(c)) reasons.add("data");
  }
  return reasons.size ? { level: "high", reasons: [...reasons] } : { level: "low", reasons: [] };
}

/** The model family (`opus`, `sonnet`, `haiku`) of a model id, else the id itself. */
export const modelFamily = (model: string): string => /\b(opus|sonnet|haiku)\b/i.exec(model)?.[1]?.toLowerCase() ?? model;

/** Default spot rate (percent) for a model outside the known families. */
const SPOT_RATE_OTHER = SPOT_RATE.sonnet;

/** Deterministic spot check: a stable hash of the rid below the rate (percent; default the model family's, P2-D raises it for unreliable workers). */
export function spotCheck(rid: string, model: string, rate: number = (SPOT_RATE as Record<string, number>)[modelFamily(model)] ?? SPOT_RATE_OTHER): boolean {
  let h = 0;
  for (const ch of rid) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 100 < rate;
}

/** Source files whose edit makes an untraced "fixed" claim matter (critic item 16); docs and config edits do not. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|rb|php|cs|cpp|cc|c|h|hpp|sh|sql|vue|svelte)$/i;

/** True when the manager must verify the report itself (plan §4 "Need verify"). */
export function needsVerify(r: { status: ReportStatus | null; checks: ClaimCheck[]; risk: { level: RiskLevel }; spot: boolean; files: string[] }): boolean {
  if (r.risk.level === "high" || r.spot) return true;
  if (r.checks.some((c) => c.verdict === "contradicted")) return true;
  if (r.status !== "DONE") return false;
  const untraced = (k: string) => r.checks.some((c) => c.claim.kind === k && c.verdict === "untraced");
  return untraced("tests") || (untraced("fixed") && r.files.some((f) => CODE_FILE.test(f)));
}
