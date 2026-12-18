// One-command release: `bun scripts/release.ts <version> [--dry-run] [--resume-from <step>]`.
// Flags: --dry-run (plan only), --resume-from <step>, --skip-preflight (skips the clean-clone check before the first push).
// Every command has a hard timeout; each step prints one line with its elapsed time and any failure exits non-zero.
// Verification reads the release through the API and SHA256SUMS only: binaries are never downloaded.
import {
  bumpChangelog, bumpPackageJson, classifyFailures, failedTestNames, foldFragments, foldProblem, parseSemver, semverGreater, unreleasedBody,
  verifyAssets, type ReleaseAsset,
} from "./release.lib";
import { buildFeedbackBinaries } from "./release.feedback.build";
import { runPreflight } from "./release.preflight";
import { runSetup } from "./ci.setup";
import { CHANGES_DIR } from "../src/whatsnew/whatsnew.fragment.ts";
import { readFragments } from "../src/whatsnew/whatsnew.source.ts";

const MIN = 60_000;
const GIT_MS = 60_000; // also covers push and fetch over a slow link
const API_MS = 30_000;
const WATCH_MS = 15 * MIN;
const SCAN_MS = 5 * MIN;
const SUMS_CURL_S = 20;
const RUN_LOOKUP_MS = 3 * MIN;
const TRAILER = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";
const STEPS = ["preconditions", "branch-and-bump", "secret-scan", "preflight", "ci-gate", "merge-push-tag", "release-workflow", "verify", "cleanup", "feedback-binaries"] as const;

async function sh(cmd: string[], timeoutMs: number, opts: { input?: string; okCodes?: number[] } = {}): Promise<string> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: opts.input ? new Blob([opts.input]) : "ignore", timeout: timeoutMs, killSignal: "SIGKILL" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const label = cmd.slice(0, 3).join(" ");
  if (p.signalCode) throw new Error(`\`${label}\` timed out after ${Math.round(timeoutMs / 1000)}s`);
  if (!(opts.okCodes ?? [0]).includes(p.exitCode ?? -1)) throw new Error(`\`${label}\` exited ${p.exitCode}: ${(err || out).trim().slice(-600)}`);
  return out;
}
const git = (args: string[], ms = GIT_MS) => sh(["git", ...args], ms).then((s) => s.trim());
const gh = (args: string[], ms = API_MS) => sh(["gh", ...args], ms).then((s) => s.trim());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for a workflow run of this exact sha to appear, then returns its id. */
async function findRun(workflow: string, branch: string, event: string, sha: string): Promise<string> {
  const end = Date.now() + RUN_LOOKUP_MS;
  while (Date.now() < end) {
    const runs = JSON.parse(await gh(["run", "list", "--workflow", workflow, "--branch", branch, "--event", event, "--limit", "10", "--json", "databaseId,headSha"])) as { databaseId: number; headSha: string }[];
    const run = runs.find((r) => r.headSha === sha);
    if (run) return String(run.databaseId);
    await sleep(5000);
  }
  throw new Error(`no ${workflow} run for ${sha.slice(0, 8)} on ${branch} within ${RUN_LOOKUP_MS / MIN} min`);
}

type Ctx = { v: string; tag: string; branch: string };

/** Returns every unmet precondition (not just the first), so a dry run shows them all. */
async function preconditions({ v, tag }: Ctx): Promise<string[]> {
  const bad: string[] = [];
  if (!parseSemver(v)) return [`"${v}" is not a valid x.y.z version`];
  const pkg = JSON.parse(await Bun.file("package.json").text()).version as string;
  if (!semverGreater(v, pkg)) bad.push(`version ${v} is not greater than package.json ${pkg}`);
  const dirty = (await git(["status", "--porcelain"])).split("\n").filter((l) => l && l !== "?? xnote.md");
  if (dirty.length) bad.push(`working tree is not clean: ${dirty.slice(0, 5).join("; ")}`);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main") bad.push(`on branch ${branch}, release from main`);
  await git(["fetch", "origin", "main"]);
  const behind = Number(await git(["rev-list", "--count", "HEAD..origin/main"]));
  if (branch === "main" && behind > 0) bad.push(`main is ${behind} commit(s) behind origin/main`);
  const changelog = await Bun.file("CHANGELOG.md").text();
  const frags = readFragments(".");
  if (!unreleasedBody(changelog) && !frags.length) bad.push("CHANGELOG has no non-empty `## [Unreleased]` and changes/ has no fragments");
  const unfoldable = foldProblem(changelog, frags); // before any checkout or bump, so a bad fragment never stops a release halfway
  if (unfoldable) bad.push(unfoldable);
  if (await git(["tag", "-l", tag])) bad.push(`tag ${tag} already exists locally`);
  if (await git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`])) bad.push(`tag ${tag} already exists on origin`);
  return bad;
}

async function branchAndBump({ v, branch }: Ctx) {
  await git(["checkout", "-b", branch]);
  const today = new Date().toISOString().slice(0, 10);
  await Bun.write("package.json", bumpPackageJson(await Bun.file("package.json").text(), v));
  const frags = readFragments(".");
  const folded = foldFragments(await Bun.file("CHANGELOG.md").text(), frags);
  await Bun.write("CHANGELOG.md", bumpChangelog(folded, v, today));
  if (frags.length) await git(["rm", "-q", ...frags.map((f) => `${CHANGES_DIR}/${f.name}`)]); // folded into CHANGELOG.md
  await git(["add", "package.json", "CHANGELOG.md"]); // never `add -A`: untracked files stay out
  await git(["commit", "-m", `chore(release): bump version to ${v}`, "-m", TRAILER]);
}

async function secretScan() {
  // gitleaks exits 1 on a finding; sh() turns that into a failure with the redacted report.
  await sh(["gitleaks", "git", "--redact", "--no-banner", "--log-opts=origin/main..HEAD", "."], SCAN_MS);
}

async function watchRun(id: string): Promise<boolean> {
  try { await sh(["gh", "run", "watch", id, "--exit-status", "--interval", "15"], WATCH_MS); return true; }
  catch (e) { if (String(e).includes("timed out")) throw e; return false; }
}

async function checkJobsPassed(id: string): Promise<boolean> {
  const { jobs } = JSON.parse(await gh(["run", "view", id, "--json", "jobs"])) as { jobs: { name: string; conclusion: string }[] };
  const checks = [1, 2, 3, 4].map((n) => jobs.find((j) => j.name === `check (${n})`));
  return checks.every((j) => j?.conclusion === "success");
}

async function ciGate({ branch }: Ctx) {
  await git(["push", "-u", "origin", branch]);
  const sha = await git(["rev-parse", "HEAD"]);
  await gh(["workflow", "run", "ci.yml", "--ref", branch]);
  let id = await findRun("ci.yml", branch, "workflow_dispatch", sha);
  for (let attempt = 0; ; attempt++) {
    if ((await watchRun(id)) && (await checkJobsPassed(id))) return;
    const log = await sh(["gh", "run", "view", id, "--log-failed"], API_MS * 2, { okCodes: [0, 1] });
    const names = failedTestNames(log);
    const { rerun, unknown } = classifyFailures(names);
    if (!rerun || attempt > 0) {
      const shown = names.length ? names.map((n) => `  (fail) ${n}`).join("\n") : "  (no failed test names found; see the run log)";
      throw new Error(`CI failed on run ${id}${unknown.length || !names.length ? "" : " again after one rerun"}:\n${shown}`);
    }
    console.log(`    flake rerun: ${names.length} known flaky test(s) failed in run ${id}`);
    await gh(["run", "rerun", id, "--failed"]);
    await sleep(10_000);
  }
}

async function mergePushTag({ branch, tag }: Ctx) {
  await git(["checkout", "main"]);
  await git(["merge", "--ff-only", branch]);
  await git(["push", "origin", "main"]);
  await git(["tag", tag]);
  await git(["push", "origin", tag]);
}

async function releaseWorkflow({ tag }: Ctx) {
  const sha = await git(["rev-list", "-n", "1", tag]);
  const id = await findRun("release.yml", tag, "push", sha);
  if (!(await watchRun(id))) throw new Error(`release.yml run ${id} failed: gh run view ${id} --log-failed`);
}

async function verify({ tag }: Ctx) {
  const repo = await gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
  const rel = JSON.parse(await gh(["api", `repos/${repo}/releases/tags/${tag}`])) as { assets: (ReleaseAsset & { browser_download_url: string })[] };
  const sums = rel.assets.find((a) => a.name === "SHA256SUMS");
  if (!sums) throw new Error(`release ${tag} has no SHA256SUMS`);
  const text = await sh(["curl", "-fsSL", "--max-time", String(SUMS_CURL_S), sums.browser_download_url], (SUMS_CURL_S + 5) * 1000);
  const problems = verifyAssets(rel.assets, text);
  if (problems.length) throw new Error(`release ${tag} failed verification:\n  ${problems.join("\n  ")}`);
}

async function cleanup({ branch }: Ctx) {
  if ((await git(["rev-parse", "--abbrev-ref", "HEAD"])) === branch) await git(["checkout", "main"]);
  await git(["branch", "-d", branch]);
  await git(["push", "origin", "--delete", branch]);
}

/** Runs the clean-clone check (scripts/release.preflight.ts) before the release branch is pushed; `--skip-preflight` drops it with a warning. */
async function preflight(skip: boolean) {
  if (skip) return void console.warn("WARNING: --skip-preflight: the clean-clone check was NOT run; CI is the first place a missing setup shows up");
  if (!(await runPreflight())) throw new Error("preflight failed (summary above); fix it, then --resume-from preflight");
}

/** Rebuilds feedback-server's binaries from the released tree and prints each file's sha256 and size. Builds only: nothing is deployed. */
async function feedbackBinaries() {
  const failure = await runSetup(); // deps and console bundle of the tree that is now on main
  if (failure) throw new Error(failure);
  for (const line of await buildFeedbackBinaries()) console.log(`    ${line}`);
}

/** Steps 3 and 4 act on the release branch; a resumed run may start somewhere else. */
async function onBranch(branch: string) {
  if ((await git(["rev-parse", "--abbrev-ref", "HEAD"])) !== branch) await git(["checkout", branch]);
}

const RUN: Record<(typeof STEPS)[number], (c: Ctx) => Promise<unknown>> = {
  preflight: async (c) => { await onBranch(c.branch); await preflight(Bun.argv.includes("--skip-preflight")); },
  "feedback-binaries": feedbackBinaries,
  preconditions: async (c) => { const bad = await preconditions(c); if (bad.length) throw new Error(bad.map((b) => `\n  - ${b}`).join("")); },
  "branch-and-bump": branchAndBump,
  "secret-scan": async (c) => { await onBranch(c.branch); await secretScan(); },
  "ci-gate": async (c) => { await onBranch(c.branch); await ciGate(c); },
  "merge-push-tag": mergePushTag,
  "release-workflow": releaseWorkflow,
  verify,
  cleanup,
};

async function main() {
  const args = Bun.argv.slice(2);
  const dry = args.includes("--dry-run");
  const ri = args.indexOf("--resume-from");
  const resume = ri >= 0 ? args[ri + 1] ?? "" : "";
  const v = args.find((a, i) => !a.startsWith("--") && !(ri >= 0 && i === ri + 1));
  if (!v) throw new Error("usage: bun scripts/release.ts <version> [--dry-run] [--resume-from <step>] [--skip-preflight]");
  const from = resume ? (/^\d+$/.test(resume) ? Number(resume) - 1 : STEPS.indexOf(resume as (typeof STEPS)[number])) : 0;
  if (from < 0 || from >= STEPS.length) throw new Error(`--resume-from "${resume}": use 1-${STEPS.length} or one of ${STEPS.join(", ")}`);
  const ctx: Ctx = { v, tag: `v${v}`, branch: `release/${v}` };

  const total = performance.now();
  const steps = dry ? [0] : STEPS.map((_, i) => i).filter((i) => i >= from);
  for (const i of steps) {
    const t = performance.now();
    const name = STEPS[i]!;
    try { await RUN[name](ctx); }
    catch (e) {
      console.error(`FAIL [${i + 1}/${STEPS.length}] ${name} (${((performance.now() - t) / 1000).toFixed(1)}s): ${e instanceof Error ? e.message : e}`);
      if (i > 0) console.error(`fix the cause, then: bun scripts/release.ts ${v} --resume-from ${name}`);
      process.exit(1);
    }
    console.log(`ok   [${i + 1}/${STEPS.length}] ${name} (${((performance.now() - t) / 1000).toFixed(1)}s)`);
  }
  if (dry) {
    console.log(`\nPlan for ${ctx.tag} (dry run, nothing changed):`);
    STEPS.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
  } else console.log(`released ${ctx.tag} in ${((performance.now() - total) / 1000 / 60).toFixed(1)} min`);
}

main().catch((e) => { console.error(`FAIL ${e instanceof Error ? e.message : e}`); process.exit(1); });
