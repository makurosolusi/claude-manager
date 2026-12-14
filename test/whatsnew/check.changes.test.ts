import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { needsFragment } from "../../scripts/check.changes.lib.ts";
import { useTempHome } from "../test.home.ts";

const ctx = useTempHome();
const SCRIPT = join(import.meta.dir, "..", "..", "scripts", "check.changes.ts");
const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false"]; // test-only identity

describe("needsFragment", () => {
  test("src/ changed with no fragment is flagged, naming the files", () => {
    expect(needsFragment(["src/a.ts", "README.md"], ["feat(x): y"])).toContain("changes src/a.ts but adds no changelog fragment");
  });

  test("a fragment, a CHANGELOG edit or the trailer passes; test-only and non-src changes pass", () => {
    expect(needsFragment(["src/a.ts", "changes/my-thing.fixed.md"], [])).toBeNull();
    expect(needsFragment(["src/a.ts", "CHANGELOG.md"], [])).toBeNull();
    expect(needsFragment(["src/a.ts"], ["refactor(x): y\n\nChangelog: none\nCo-Authored-By: z"])).toBeNull();
    expect(needsFragment(["src/a.test.ts", "test/b.test.ts", "docs/x.md"], [])).toBeNull();
  });

  test("a misnamed fragment or the trailer text inside a sentence does not count", () => {
    expect(needsFragment(["src/a.ts", "changes/README.md"], [])).not.toBeNull();
    expect(needsFragment(["src/a.ts", "changes/x.md"], [])).not.toBeNull();
    expect(needsFragment(["src/a.ts"], ["we said Changelog: none later"])).not.toBeNull();
  });
});

describe("bun scripts/check.changes.ts", () => {
  const run = async (cwd: string, args: string[]) => {
    const p = Bun.spawn(["git", ...GIT_ID, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    if ((await p.exited) !== 0) throw new Error(`git ${args.join(" ")}: ${await new Response(p.stderr).text()}`);
  };
  const check = async (cwd: string) => {
    const p = Bun.spawn(["bun", SCRIPT, "main"], { cwd, stdout: "pipe", stderr: "pipe" });
    const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
    return { code, err };
  };

  test("flags a branch without a fragment; a `Changelog: none` commit opts out", async () => {
    const repo = join(ctx.home, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    await run(repo, ["init", "-q", "-b", "main"]);
    writeFileSync(join(repo, "README.md"), "x\n");
    await run(repo, ["add", "."]);
    await run(repo, ["commit", "-qm", "init"]);
    await run(repo, ["checkout", "-qb", "feature/x"]);
    writeFileSync(join(repo, "src", "a.ts"), "export {};\n");
    await run(repo, ["add", "."]);
    await run(repo, ["commit", "-qm", "feat(a): add a"]);
    const flagged = await check(repo);
    expect(flagged.code).toBe(1);
    expect(flagged.err).toContain("adds no changelog fragment");
    await run(repo, ["commit", "-q", "--allow-empty", "-m", "chore(a): internal\n\nChangelog: none"]);
    expect((await check(repo)).code).toBe(0);
  });
});
