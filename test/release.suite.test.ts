import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { recordSuite, runSuite, shardStarter, summaryOf, type SuiteDeps } from "../scripts/release.suite";

const ROOT = join(import.meta.dir, "..");
const OLD = "a".repeat(40);
const HEAD = "b".repeat(40);
const FLAKE = "hook perf p95 stays low";
const FILES = ["./test/a.test.ts", "./test/notes.test.ts"];

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "cm-suite-")); made.push(d); return d; };

/** What the fake runner leaves behind: its log and how it ended. */
type Run = { log: string; code: number; killed?: boolean; during?: () => void };
const summary = (files: number, failed: string[] = []) => [`${files} file(s), ${failed.length} failed`, ...failed.map((f) => `  ${f}`), ""].join("\n");
const pass = (files = 2): Run => ({ code: 0, log: `shard 1/1: ${files} file(s)\n(pass) ok [1ms]\n${summary(files)}` });
const fail = (names: string[], file = FILES[0]!, files = 2): Run => ({ code: 1, log: `${names.map((n) => `(fail) ${n} [3ms]`).join("\n")}\n${summary(files, [file])}` });

function setup(runs: Run[], proof?: unknown) {
  const root = tempDir();
  mkdirSync(join(root, "test"), { recursive: true });
  mkdirSync(join(root, "dist", "suite"), { recursive: true });
  writeFileSync(join(root, "test", "a.test.ts"), "// math");
  writeFileSync(join(root, "test", "notes.test.ts"), "// reads CHANGELOG.md");
  const proofFile = join(root, "dist", "suite", "result.json");
  if (proof !== undefined) writeFileSync(proofFile, typeof proof === "string" ? proof : JSON.stringify(proof));
  const repo = { head: HEAD, status: "", ancestor: true, diff: "" };
  const started: string[] = [];
  const posted: string[][] = [];
  const deps: SuiteDeps = {
    root,
    git: async ([cmd]) => {
      if (cmd === "status") return repo.status;
      if (cmd === "rev-parse") return repo.head;
      if (cmd === "diff") return repo.diff;
      if (!repo.ancestor) throw new Error("exit 1");
      return "";
    },
    gh: async (args) => { posted.push(args); return "{}"; },
    start: async ({ log, ciFiles }) => {
      started.push(ciFiles);
      const run = runs.shift()!;
      writeFileSync(log, run.log);
      run.during?.();
      return { code: run.code, killed: run.killed ?? false };
    },
    say: () => {},
  };
  const written = async () => (existsSync(proofFile) ? ((await Bun.file(proofFile).json()) as { sha: string; files: number; failed: string[] }) : null);
  return { deps, repo, started, posted, written };
}
const proofFor = (sha: string, files = 2, failed: string[] = []) => ({ sha, files, failed, at: "2026-12-30T00:00:00.000Z", platform: "darwin-arm64" });

describe("runSuite", () => {
  test("a clean tree where every file passes writes the result for HEAD", async () => {
    const s = setup([pass()]);
    await runSuite(s.deps);
    expect(s.started).toEqual([""]); // "" = every file, whatever CI_FILES the caller's shell has
    expect(await s.written()).toMatchObject({ sha: HEAD, files: 2, failed: [], platform: `${process.platform}-${process.arch}` });
  });

  test("a dirty tree is refused before anything runs, naming the files", async () => {
    const s = setup([]);
    s.repo.status = " M src/a.ts\n?? new.txt";
    await expect(runSuite(s.deps)).rejects.toThrow(" M src/a.ts; ?? new.txt");
    expect(s.started).toEqual([]);
  });

  test("the owner's untracked notes don't make the tree dirty", async () => {
    const s = setup([pass()]);
    s.repo.status = "?? xnote.md";
    await expect(runSuite(s.deps)).resolves.toMatchObject({ sha: HEAD });
  });

  test("an unknown failure throws with the test and the log path; the result keeps the failed file", async () => {
    const s = setup([fail(["math > adds"])]);
    const err = await runSuite(s.deps).then(() => "", (e: Error) => e.message);
    expect(err).toContain("(fail) math > adds");
    expect(err).toContain(join("dist", "suite", `${HEAD.slice(0, 8)}.log`));
    expect(s.started).toHaveLength(1);
    expect(await s.written()).toMatchObject({ sha: HEAD, failed: [FILES[0]] });
  });

  test("only known flakes: the failed files run once more and a pass counts", async () => {
    const s = setup([fail([FLAKE]), pass(1)]);
    await runSuite(s.deps);
    expect(s.started).toEqual(["", FILES[0]!]);
    expect(await s.written()).toMatchObject({ sha: HEAD, files: 2 });
  });

  test("only known flakes, failing twice: throws, and the result is no pass", async () => {
    const s = setup([fail([FLAKE]), fail([FLAKE], FILES[0], 1)]);
    await expect(runSuite(s.deps)).rejects.toThrow(`(fail) ${FLAKE}`);
    expect(s.started).toHaveLength(2);
    expect(await s.written()).toMatchObject({ failed: [FILES[0]] });
  });

  test("a proof for HEAD starts no test process", async () => {
    const s = setup([], proofFor(HEAD));
    await expect(runSuite(s.deps)).resolves.toEqual(proofFor(HEAD));
    expect(s.started).toEqual([]);
  });

  test("only release files differ from a passed ancestor: only the files that read them run", async () => {
    const s = setup([pass(1)], proofFor(OLD));
    s.repo.diff = "package.json\nCHANGELOG.md\nchanges/x.fixed.md";
    await runSuite(s.deps);
    expect(s.started).toEqual(["./test/notes.test.ts"]);
    expect(await s.written()).toMatchObject({ sha: HEAD, files: 2 });
  });

  test.each<[string, Record<string, string>, boolean]>([
    ["a helper reads it", { "test/x.helper.ts": 'export const x = "CHANGELOG.md";' }, true],
    ["two helpers down, past a circle and a missing path", {
      "test/x.helper.ts": 'import { y } from "./y.helper.ts";\nimport "./gone";\nexport const x = y;',
      "test/y.helper.ts": 'import { x } from "./x.helper";\nimport { z } from "../scripts/z";\nexport const y = [x, z];',
      "scripts/z.ts": 'export const z = "CHANGELOG.md";',
    }, true],
    ["a circle that never reads it", {
      "test/x.helper.ts": 'import { y } from "./y.helper";\nexport const x = y;',
      "test/y.helper.ts": 'import { x } from "./x.helper";\nexport const y = x;',
    }, false],
    ["only src/ reads it", { "test/x.helper.ts": 'export { x } from "../src/x";', "src/x.ts": 'export const x = "CHANGELOG.md";' }, false],
  ])("a release file changed, a test imports a helper and %s", async (_, sources, again) => {
    const s = setup([pass(again ? 2 : 1)], proofFor(OLD, 3));
    for (const [path, text] of Object.entries(sources)) {
      mkdirSync(dirname(join(s.deps.root, path)), { recursive: true });
      writeFileSync(join(s.deps.root, path), text);
    }
    writeFileSync(join(s.deps.root, "test", "a.test.ts"), 'import { x } from "./x.helper";\nx;');
    s.repo.diff = "CHANGELOG.md";
    await runSuite(s.deps);
    expect(s.started).toEqual([(again ? FILES : FILES.slice(1)).join(" ")]);
  });

  const after = (diff: string, run: Run) => {
    const s = setup([run], proofFor(OLD, 2, FILES));
    s.repo.diff = diff;
    return s;
  };
  const changedTests = "test/a.test.ts\ntest/notes.test.ts";

  test("failed files of an ancestor, then only those tests changed and pass: a pass for HEAD", async () => {
    const s = after(changedTests, pass());
    await runSuite(s.deps);
    expect(s.started).toEqual([FILES.join(" ")]);
    expect(await s.written()).toMatchObject({ sha: HEAD, files: 2, failed: [] });
  });

  test("one of them still fails: throws and the result for HEAD lists that one", async () => {
    const s = after(changedTests, fail(["math > adds"]));
    await expect(runSuite(s.deps)).rejects.toThrow("(fail) math > adds");
    expect(await s.written()).toMatchObject({ sha: HEAD, failed: [FILES[0]] });
  });

  test.each(["test/helpers/x.ts", "src/a.ts"])("as above but %s changed too: the whole suite runs", async (other) => {
    const s = after(`${changedTests}\n${other}`, pass());
    await runSuite(s.deps);
    expect(s.started).toEqual([""]);
  });

  test("a failed run of HEAD itself runs only the failed file again; a deleted one is skipped", async () => {
    const s = setup([pass(1)], proofFor(HEAD, 3, [FILES[0]!, "./test/gone.test.ts"]));
    await runSuite(s.deps);
    expect(s.started).toEqual([FILES[0]!]);
    expect(await s.written()).toMatchObject({ failed: [] });
  });

  test.each([
    ["a src file differs", "package.json\nsrc/a.ts", true],
    ["the proven commit is not an ancestor", "package.json", false],
  ])("%s: the whole suite runs", async (_, diff, ancestor) => {
    const s = setup([pass()], proofFor(OLD));
    Object.assign(s.repo, { diff, ancestor });
    await runSuite(s.deps);
    expect(s.started).toEqual([""]);
  });

  test.each(["", "{", "null", JSON.stringify({ sha: HEAD })])("a damaged result.json (%p) counts as none", async (text) => {
    const s = setup([pass()], text);
    await runSuite(s.deps);
    expect(s.started).toEqual([""]);
  });

  test("HEAD moved or the tree changed while the suite ran: throws, no proof", async () => {
    for (const change of [{ head: "c".repeat(40) }, { status: " M src/a.ts" }]) {
      const s = setup([]);
      const start = s.deps.start;
      s.deps.start = setup([{ ...pass(), during: () => Object.assign(s.repo, change) }]).deps.start;
      await expect(runSuite(s.deps)).rejects.toThrow(/HEAD moved|clean tree/);
      expect(await s.written()).toBeNull();
      s.deps.start = start;
    }
  });

  test.each<[string, Run]>([
    ["no log at all", { code: 0, log: "" }],
    ["no summary line", { code: 0, log: "(pass) ok [1ms]\n" }],
    ["a summary cut off", { code: 1, log: "2 file(s), 1 failed\n  ./test/a" }],
    ["a failed list cut short", { code: 1, log: "2 file(s), 2 failed\n  ./test/a.test.ts\n" }],
    ["a summary that is not the end of the log", { code: 0, log: `${summary(2)}(pass) more [1ms]\n` }],
    ["a kill at the limit", { ...pass(), killed: true }],
    ["a bad exit with nothing failed", { ...pass(), code: 1 }],
    ["fewer files than there are", pass(1)],
  ])("never a pass: %s", async (_, run) => {
    const s = setup([run]);
    await expect(runSuite(s.deps)).rejects.toThrow("log: ");
    expect(await s.written()).toBeNull();
  });

  test("summaryOf reads the runner's closing lines", () => {
    expect(summaryOf(summary(912, FILES))).toEqual({ files: 912, failed: FILES });
    expect(summaryOf(summary(0))).toBeNull();
  });
});

describe("recordSuite", () => {
  test("posts the full-suite status for the proven commit", async () => {
    const s = setup([], proofFor(HEAD, 912));
    await recordSuite(HEAD, s.deps);
    expect(s.posted).toEqual([[
      "api", "-X", "POST", `repos/{owner}/{repo}/statuses/${HEAD}`,
      "-f", "state=success", "-f", "context=full-suite", "-f", "description=912 test files passed on darwin-arm64",
    ]]);
  });

  test.each([proofFor(OLD), proofFor(HEAD, 2, [FILES[0]!]), undefined])("without a proof for that sha it throws and posts nothing (%p)", async (proof) => {
    const s = setup([], proof);
    await expect(recordSuite(HEAD, s.deps)).rejects.toThrow(`no full-suite proof for ${HEAD}`);
    expect(s.posted).toEqual([]);
  });

  test("a refused post names the commit", async () => {
    const s = setup([], proofFor(HEAD));
    s.deps.gh = async () => { throw new Error("HTTP 422"); };
    await expect(recordSuite(HEAD, s.deps)).rejects.toThrow(`cannot record the full-suite status on ${HEAD} (is the commit pushed?): HTTP 422`);
  });
});

describe("the real starter", () => {
  const stub = (body: string) => {
    const root = tempDir();
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts", "test.shard.ts"), body);
    return root;
  };

  test("runs the runner as shard 1 of 1 with CI_FILES, everything into the log", async () => {
    const root = stub('console.log(Bun.argv.slice(2).join(" "), process.env.CI_FILES); console.error("err"); process.exit(3);');
    const log = join(root, "out.log");
    expect(await shardStarter(root)({ log, ciFiles: "./test/a.test.ts", timeoutMs: 20_000 })).toEqual({ code: 3, killed: false });
    expect(await Bun.file(log).text()).toBe("1 1 ./test/a.test.ts\nerr\n");
  });

  test("kills the runner at the limit", async () => {
    const root = stub("await Bun.sleep(30_000);");
    expect(await shardStarter(root)({ log: join(root, "out.log"), ciFiles: "", timeoutMs: 500 })).toMatchObject({ killed: true });
  });
});

describe("workflows", () => {
  type Step = { name?: string; run?: string; if?: string };
  type Workflow = { jobs: Record<string, { permissions?: Record<string, string>; strategy?: { matrix: { shard: string } }; steps: Step[] }> };
  const workflow = async (name: string) => Bun.YAML.parse(await Bun.file(join(ROOT, ".github", "workflows", name)).text()) as Workflow;

  /** Runs release.yml's proof step as GitHub does, with a `gh` that answers from these samples ("error": the call fails). */
  async function proofStep(statuses: unknown, checks: unknown) {
    const step = (await workflow("release.yml")).jobs.release!.steps.find((s) => s.name === "Test proof for this commit")!;
    const bin = tempDir();
    const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
    fake("git", `echo ${HEAD}`);
    fake("gh", 'case "$2" in */statuses*) body="$STATUSES" ;; *) body="$CHECKS" ;; esac\n[ "$body" = error ] && exit 1\nprintf %s "$body" | jq -r "$4"');
    const json = (v: unknown) => (v === "error" ? "error" : JSON.stringify(v));
    const p = Bun.spawn(["bash", "-e", "-c", step.run!], {
      env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", STATUSES: json(statuses), CHECKS: json(checks) },
      stdout: "pipe", stderr: "pipe",
    });
    return { code: await p.exited, out: await new Response(p.stdout).text() };
  }
  const status = (state: string, context = "full-suite") => ({ state, context });
  const suite = (id: number, ...green: number[]) => green.map((n) => ({ name: `check (${n})`, conclusion: "success", check_suite: { id } }));
  const checks = (...green: number[]) => ({ check_runs: suite(1, ...green) });

  test("green shards of two check suites don't add up", async () => {
    const { code, out } = await proofStep([], { check_runs: [...suite(1, 1, 2), ...suite(2, 3, 4)] });
    expect(code).toBe(1);
    expect(out).toContain("green check shards: 2 of 4");
  });

  test("one whole check suite passes beside a half-green one", async () => {
    expect((await proofStep([], { check_runs: [...suite(1, 1, 2), ...suite(2, 1, 2, 3, 4)] })).code).toBe(0);
  });

  test("no check runs and no status is 0 of 4", async () => {
    expect((await proofStep([], checks())).out).toContain("green check shards: 0 of 4");
  });

  test("passes on a newest full-suite success, or on four green shards", async () => {
    expect((await proofStep([status("failure", "other"), status("success"), status("failure")], "error")).code).toBe(0);
    expect((await proofStep([], checks(1, 2, 3, 4))).code).toBe(0);
  });

  test.each<[string, unknown, unknown]>([
    ["nothing", [], checks()],
    ["only check (1)", [], checks(1)],
    ["a newer failure over an old success", [status("failure"), status("success")], checks(1)],
    ["another context", [status("success", "lint")], checks()],
    ["the status call failing", "error", checks(1, 2, 3, 4)],
    ["the check call failing", [], "error"],
    ["an answer without check runs", [], {}],
    ["green checks that name no check suite", [], { check_runs: [1, 2, 3, 4].map((n) => ({ name: `check (${n})`, conclusion: "success" })) }],
  ])("fails with the commit and the command: %s", async (_, statuses, runs) => {
    const { code, out } = await proofStep(statuses, runs);
    expect(code).toBe(1);
    expect(out).toContain(`::error::no test proof for commit ${HEAD}`);
    expect(out).toContain("bun scripts/release.suite.ts --record");
  });

  test("release.yml runs no tests and may read statuses", async () => {
    const job = (await workflow("release.yml")).jobs.release!;
    expect(job.permissions).toEqual({ contents: "write", checks: "read", statuses: "read" });
    expect(job.steps.some((s) => /bun test|test\.shard/.test(s.run ?? ""))).toBe(false);
  });

  test("ci.yml runs the suite, in 4 shards, on pull requests only", async () => {
    const job = (await workflow("ci.yml")).jobs.check!;
    expect(job.strategy!.matrix.shard).toBe("${{ fromJSON(github.event_name == 'pull_request' && '[1, 2, 3, 4]' || '[1]') }}");
    expect(job.steps.find((s) => s.run?.includes("test.shard"))!.if).toBe("github.event_name == 'pull_request'");
  });
});
