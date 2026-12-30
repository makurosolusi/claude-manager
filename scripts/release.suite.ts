// The full test suite runs on the Mac that makes the release, not on GitHub: `bun scripts/release.suite.ts [--record]`.
// Every complete run writes dist/suite/result.json; `--record` posts a pass as the `full-suite` commit status release.yml
// asks for. A result of an ancestor commit is reused where only tests or release files changed since.
import { mkdirSync, openSync, closeSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { classifyFailures, failedTestNames } from "./release.lib";
import type { Gh } from "./release.ci";

const SUITE_MS = 75 * 60_000;
const GIT_MS = 60_000; // also covers push and fetch over a slow link
const API_MS = 30_000;
const NICE = "5"; // the Mac stays usable while the suite runs
const SUITE_DIR = join("dist", "suite");
const RESULT = join(SUITE_DIR, "result.json");
/** Paths a release commit changes. */
const RELEASE_ONLY = /^(package\.json$|CHANGELOG\.md$|changes\/)/;
/** A test file itself; a helper next to it does not count, many tests may depend on it. */
const TEST_FILE = /^test\/.+\.test\.tsx?$/;
/** A test file that mentions one of these may read what a release commit changes, so it runs again. */
const READS_RELEASE_FILES = ["CHANGELOG", "whatsnew", "changes/", "package.json"];
/** Untracked files that don't make a tree dirty: the owner's notes, never part of a commit. */
const IGNORED_DIRT = ["?? xnote.md"];

/** `files`: test files the result covers. `failed`: those that did not pass (`./test/x.test.ts`); empty = a pass. */
export type SuiteResult = { sha: string; files: number; failed: string[]; at: string; platform: string };

/** Runs scripts/test.shard.ts with `ciFiles` as CI_FILES ("" = every file), all output into the file `log`. */
export type StartSuite = (run: { log: string; ciFiles: string; timeoutMs: number }) => Promise<{ code: number; killed: boolean }>;

export type SuiteDeps = {
  root: string;
  git: (args: string[]) => Promise<string>;
  gh: Gh;
  start: StartSuite;
  say: (line: string) => void;
};

export async function sh(cmd: string[], timeoutMs: number, cwd?: string): Promise<string> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: timeoutMs, killSignal: "SIGKILL" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const label = cmd.slice(0, 3).join(" ");
  if (p.signalCode) throw new Error(`\`${label}\` timed out after ${Math.round(timeoutMs / 1000)}s`);
  if (p.exitCode !== 0) throw new Error(`\`${label}\` exited ${p.exitCode}: ${(err || out).trim().slice(-600)}`);
  return out;
}

export function shardStarter(root: string): StartSuite {
  return async ({ log, ciFiles, timeoutMs }) => {
    const fd = openSync(log, "w");
    try {
      const p = Bun.spawn(["nice", "-n", NICE, "bun", "scripts/test.shard.ts", "1", "1"], {
        cwd: root, env: { ...process.env, CI_FILES: ciFiles }, stdio: ["ignore", fd, fd], timeout: timeoutMs, killSignal: "SIGKILL",
      });
      const code = await p.exited;
      return { code, killed: !!p.signalCode };
    } finally {
      closeSync(fd);
    }
  };
}

export function suiteDeps(root = resolve(import.meta.dir, "..")): SuiteDeps {
  return {
    root,
    git: (args) => sh(["git", ...args], GIT_MS, root).then((s) => s.trimEnd()),
    gh: (args) => sh(["gh", ...args], API_MS, root).then((s) => s.trim()),
    start: shardStarter(root),
    say: (line) => console.log(line),
  };
}

/** The lines of `git status --porcelain` that make a tree dirty. */
export const dirtyFiles = (porcelain: string): string[] => porcelain.split("\n").filter((l) => l && !IGNORED_DIRT.includes(l));

/** The runner's closing lines; null unless the log ends with a whole summary. */
export function summaryOf(log: string): { files: number; failed: string[] } | null {
  const m = /(?:^|\n)(\d+) file\(s\), (\d+) failed\n((?:  [^\n]+\n)*)$/.exec(log);
  if (!m) return null;
  const failed = m[3]!.split("\n").filter(Boolean).map((l) => l.trim());
  const files = Number(m[1]);
  return files > 0 && failed.length === Number(m[2]) ? { files, failed } : null;
}

async function cleanHead(deps: SuiteDeps): Promise<string> {
  const dirty = dirtyFiles(await deps.git(["status", "--porcelain"]));
  if (dirty.length) throw new Error(`the full suite needs a clean tree; commit or remove: ${dirty.join("; ")}`);
  return deps.git(["rev-parse", "HEAD"]);
}

/** result.json, or null when it is missing or damaged. */
async function readResult(root: string): Promise<SuiteResult | null> {
  let r: Partial<SuiteResult> | null;
  try {
    r = (await Bun.file(join(root, RESULT)).json()) as Partial<SuiteResult> | null;
  } catch {
    return null; // no result: the whole suite runs
  }
  const whole = typeof r?.sha === "string" && /^[0-9a-f]{40}$/.test(r.sha) && Number.isInteger(r.files) && r.files! > 0
    && Array.isArray(r.failed) && r.failed.every((f) => typeof f === "string") && typeof r.at === "string" && typeof r.platform === "string";
  return whole ? (r as SuiteResult) : null;
}

async function testFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for await (const f of new Bun.Glob("**/*.test.{ts,tsx}").scan(join(root, "test"))) files.push(`./test/${f}`);
  return files.sort();
}

type Source = { reads: boolean; imports: string[] };

/** The file an import path names; null when there is none. */
async function sourceAt(base: string): Promise<string | null> {
  for (const path of [base, `${base}.ts`, `${base}.tsx`]) if (await Bun.file(path).exists()) return path;
  return null;
}

async function readSource(root: string, path: string): Promise<Source> {
  const text = await Bun.file(path).text();
  const reads = READS_RELEASE_FILES.some((n) => text.includes(n));
  if (!/\.[cm]?[jt]sx?$/.test(path)) return { reads, imports: [] };
  // src/ is not followed: almost every test reaches its one read of package.json, so a version bump would run them all.
  const followed = [join(root, "test", sep), join(root, "scripts", sep)];
  const found = new Bun.Transpiler({ loader: path.endsWith("x") ? "tsx" : "ts" }).scanImports(text);
  const relative = found.filter((i) => i.path.startsWith("."));
  const paths = await Promise.all(relative.map((i) => sourceAt(resolve(dirname(path), i.path))));
  return { reads, imports: paths.filter((p): p is string => !!p && followed.some((dir) => p.startsWith(dir))) };
}

/** The test files that mention a release file, themselves or in a file of test/ or scripts/ they import. */
async function releaseReaders(root: string, files: string[]): Promise<string[]> {
  const cache = new Map<string, Promise<Source>>();
  const source = (path: string) => cache.get(path) ?? cache.set(path, readSource(root, path)).get(path)!;
  const reaches = async (file: string) => {
    const seen = new Set([resolve(root, file)]);
    for (const path of seen) { // a Set also visits what is added while it is walked, and each path once
      const { reads, imports } = await source(path);
      if (reads) return true;
      for (const next of imports) seen.add(next);
    }
    return false;
  };
  const hits = await Promise.all(files.map(reaches));
  return files.filter((_, i) => hits[i]);
}

/** Paths that differ between `from` and `head`; null when `from` is not an ancestor of `head`. */
async function changedSince(from: string, head: string, deps: SuiteDeps): Promise<string[] | null> {
  try {
    await deps.git(["merge-base", "--is-ancestor", from, head]);
  } catch {
    return null; // not an ancestor, or unknown here: the whole suite runs
  }
  // --no-renames: a source file moved into changes/ must still show as changed.
  return (await deps.git(["diff", "--name-only", "--no-renames", `${from}..${head}`])).split("\n").filter(Boolean);
}

/** The files that can end differently from `prev`; null when the whole suite has to run. */
async function onlyAffected(prev: SuiteResult, head: string, all: string[], deps: SuiteDeps): Promise<string[] | null> {
  const changed = await changedSince(prev.sha, head, deps);
  if (!changed?.every((f) => RELEASE_ONLY.test(f) || TEST_FILE.test(f))) return null;
  const again = new Set([...prev.failed, ...changed.map((f) => `./${f}`)]);
  if (changed.some((f) => RELEASE_ONLY.test(f))) for (const f of await releaseReaders(deps.root, all)) again.add(f);
  const picked = all.filter((f) => again.has(f)); // deleted files drop out
  return picked.length ? picked : null; // CI_FILES="" would mean every file anyway
}

type Outcome = { files: number; failed: string[]; names: string[]; log: string };

/** One run of the runner over `picked`; throws unless its log proves that every one of them ran to the end. */
async function runOnce(deps: SuiteDeps, log: string, picked: string[], ciFiles: string): Promise<Outcome> {
  deps.say(`    running ${picked.length} test file(s), output in ${log}`);
  const { code, killed } = await deps.start({ log, ciFiles, timeoutMs: SUITE_MS });
  if (killed) throw new Error(`the test run was killed (limit ${SUITE_MS / 60_000} min); log: ${log}`);
  const text = (await Bun.file(log).exists()) ? await Bun.file(log).text() : "";
  const sum = summaryOf(text);
  if (!sum) throw new Error(`the test run (exit ${code}) ended without its summary; log: ${log}`);
  if (sum.files !== picked.length) throw new Error(`the test run covered ${sum.files} of ${picked.length} file(s); log: ${log}`);
  if ((code === 0) !== (sum.failed.length === 0)) throw new Error(`the test run exited ${code} with ${sum.failed.length} failed file(s); log: ${log}`);
  return { ...sum, names: failedTestNames(text), log };
}

/** Runs `picked`; when only known flakes fail, their files run once more. Returns the run that counts. */
async function runWithRerun(deps: SuiteDeps, sha: string, picked: string[], ciFiles: string): Promise<Outcome> {
  const base = join(deps.root, SUITE_DIR, sha.slice(0, 8));
  mkdirSync(join(deps.root, SUITE_DIR), { recursive: true });
  const run = await runOnce(deps, `${base}.log`, picked, ciFiles);
  if (!run.failed.length || !classifyFailures(run.names).rerun) return run;
  deps.say(`    only known flaky tests failed; running ${run.failed.length} file(s) once more`);
  return runOnce(deps, `${base}.rerun.log`, run.failed, run.failed.join(" "));
}

/** Proves HEAD passes the suite, running only what an earlier result leaves open. Throws when a test fails. */
export async function runSuite(deps: SuiteDeps): Promise<SuiteResult> {
  const sha = await cleanHead(deps);
  const prev = await readResult(deps.root);
  if (prev?.sha === sha && !prev.failed.length) {
    deps.say(`    full suite already passed for ${sha.slice(0, 8)} at ${prev.at}; nothing to run`);
    return prev;
  }
  const all = await testFiles(deps.root);
  const affected = prev && (await onlyAffected(prev, sha, all, deps));
  if (affected) deps.say(`    reusing the run of ${prev!.sha.slice(0, 8)}: only the files it leaves open`);
  const run = await runWithRerun(deps, sha, affected ?? all, affected ? affected.join(" ") : "");
  const now = await cleanHead(deps);
  if (now !== sha) throw new Error(`HEAD moved from ${sha.slice(0, 8)} to ${now.slice(0, 8)} while the suite ran; run it again`);
  const result: SuiteResult = { sha, files: all.length, failed: run.failed, at: new Date().toISOString(), platform: `${process.platform}-${process.arch}` };
  await Bun.write(join(deps.root, RESULT), `${JSON.stringify(result)}\n`);
  if (run.failed.length) {
    const lines = (run.names.length ? run.names : run.failed).map((n) => `  (fail) ${n}`);
    throw new Error(`the test suite failed:\n${lines.join("\n")}\nlog: ${run.log}`);
  }
  return result;
}

/** Posts the proof for `sha` as its `full-suite` commit status; the commit must be on GitHub. */
export async function recordSuite(sha: string, deps: SuiteDeps): Promise<void> {
  const result = await readResult(deps.root);
  if (result?.sha !== sha || result.failed.length) {
    const why = !result ? "is missing or damaged" : result.sha !== sha ? `names ${result.sha}` : `lists ${result.failed.length} failed file(s)`;
    throw new Error(`no full-suite proof for ${sha} (${RESULT} ${why}); run: bun scripts/release.suite.ts --record`);
  }
  try {
    await deps.gh([
      "api", "-X", "POST", `repos/{owner}/{repo}/statuses/${sha}`,
      "-f", "state=success", "-f", "context=full-suite",
      "-f", `description=${result.files} test files passed on ${result.platform}`,
    ]);
  } catch (err) {
    throw new Error(`cannot record the full-suite status on ${sha} (is the commit pushed?): ${(err as Error).message}`, { cause: err });
  }
}

if (import.meta.main) {
  try {
    const deps = suiteDeps();
    const { sha, files } = await runSuite(deps);
    console.log(`full suite passed for ${sha.slice(0, 8)} (${files} test files)`);
    if (Bun.argv.includes("--record")) {
      await recordSuite(sha, deps);
      console.log("recorded on GitHub as the full-suite status");
    }
  } catch (e) {
    console.error(`FAIL ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
