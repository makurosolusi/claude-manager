import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedGitDebt, clearGitDebtCache, gitDebt } from "../../src/board/board.git.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "board-git-"));
  dirs.push(d);
  return d;
};
const run = (cwd: string, ...args: string[]): void => {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
};
const commit = (cwd: string, file: string, text: string): void => {
  writeFileSync(join(cwd, file), text);
  run(cwd, "add", "-A");
  run(cwd, "commit", "-m", `edit ${file}`);
};
const repo = (): string => {
  const d = tmp();
  run(d, "init", "-q", "-b", "main");
  commit(d, "a.txt", "one\n");
  return d;
};
/** A clone-like pair: `work` tracks a bare `origin` at its first commit. */
const withUpstream = (): string => {
  const origin = tmp();
  run(origin, "init", "-q", "--bare", "-b", "main");
  const work = repo();
  run(work, "remote", "add", "origin", origin);
  run(work, "push", "-q", "-u", "origin", "main");
  return work;
};
const noLog = (): ((l: string) => void) => () => undefined;

beforeEach(clearGitDebtCache);
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("gitDebt", () => {
  test("no upstream", async () => {
    const d = repo();
    expect(await gitDebt(d, noLog())).toEqual({ unpushed: null, noUpstream: true, unreleased: 0, todo: 0 });
  });
  test("ahead of upstream", async () => {
    const d = withUpstream();
    commit(d, "b.txt", "two\n");
    commit(d, "c.txt", "three\n");
    const g = await gitDebt(d, noLog());
    expect(g).toMatchObject({ unpushed: 2, noUpstream: false });
  });
  test("unreleased counts commits since the newest tag", async () => {
    const d = repo();
    run(d, "tag", "v1.0.0");
    commit(d, "b.txt", "x\n");
    commit(d, "c.txt", "y\n");
    expect((await gitDebt(d, noLog()))?.unreleased).toBe(2);
  });
  test("a tag at HEAD leaves nothing unreleased, even with a CHANGELOG entry", async () => {
    const d = repo();
    writeFileSync(join(d, "CHANGELOG.md"), "## [Unreleased]\n- thing\n");
    run(d, "add", "-A");
    run(d, "commit", "-m", "log");
    run(d, "tag", "v1.0.0");
    expect((await gitDebt(d, noLog()))?.unreleased).toBe(0);
  });
  test("without tags a non-empty CHANGELOG Unreleased section counts", async () => {
    const d = repo();
    writeFileSync(join(d, "CHANGELOG.md"), "# Log\n\n## [Unreleased]\n### Added\n- one\n- two\n\n## [1.0.0] - 2026-01-01\n- old\n");
    expect((await gitDebt(d, noLog()))?.unreleased).toBe(2);
  });
  test("an empty Unreleased section or no CHANGELOG is zero", async () => {
    const d = repo();
    writeFileSync(join(d, "CHANGELOG.md"), "## [Unreleased]\n\n## [1.0.0]\n- old\n");
    expect((await gitDebt(d, noLog()))?.unreleased).toBe(0);
    expect((await gitDebt(repo(), noLog()))?.unreleased).toBe(0);
  });
  test("counts only added TODO/FIXME lines against the upstream", async () => {
    const d = withUpstream();
    commit(d, "b.ts", "// TODO(x): later\nconst a = 1;\n// FIXME broken\n");
    writeFileSync(join(d, "a.txt"), "one\n// TODO uncommitted\n");
    expect((await gitDebt(d, noLog()))?.todo).toBe(3);
  });
  test("without upstream the diff is against HEAD", async () => {
    const d = repo();
    writeFileSync(join(d, "a.txt"), "one\nTODO more\n");
    expect((await gitDebt(d, noLog()))?.todo).toBe(1);
  });
  test("not a repo gives null and one log line", async () => {
    const lines: string[] = [];
    expect(await gitDebt(tmp(), (l) => lines.push(l))).toBeNull();
    expect(lines).toHaveLength(1);
  });
  test("a git that outlives the timeout gives null and one log line", async () => {
    const d = repo();
    const bin = tmp();
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexec sleep 5\n");
    chmodSync(join(bin, "git"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    const lines: string[] = [];
    try {
      const started = Date.now();
      expect(await gitDebt(d, (l) => lines.push(l), 150)).toBeNull();
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      process.env.PATH = path;
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("timed out");
  });
});

describe("cache", () => {
  test("cachedGitDebt is null when cold and serves the last read after", async () => {
    const d = repo();
    expect(cachedGitDebt(d)).toBeNull();
    const first = await gitDebt(d, noLog());
    expect(cachedGitDebt(d)).toEqual(first);
    commit(d, "z.txt", "z\n");
    run(d, "tag", "v9");
    expect(await gitDebt(d, noLog())).toEqual(first);
  });
  test("a failed read is cached too, so a broken dir is not retried every call", async () => {
    const d = tmp();
    mkdirSync(join(d, "sub"));
    const lines: string[] = [];
    await gitDebt(d, (l) => lines.push(l));
    await gitDebt(d, (l) => lines.push(l));
    expect(lines).toHaveLength(1);
    expect(cachedGitDebt(d)).toBeNull();
  });
});
