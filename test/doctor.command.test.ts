import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkClaude, claudeVersionOnce } from "../src/commands/doctor.command.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

/** A stub `claude` (never the real one) that appends a line to `calls` each time it runs. */
function stubClaude(): { dir: string; calls: string } {
  const dir = join(ctx.home, "stub");
  const calls = join(ctx.home, "claude-calls");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "claude"), `#!/bin/sh\necho run >> "${calls}"\necho "2.1.332 (Claude Code)"\n`, { mode: 0o755 });
  writeFileSync(calls, "");
  return { dir, calls };
}

const runs = (calls: string) => readFileSync(calls, "utf8").split("\n").filter(Boolean).length;

test("claude --version is spawned once however many checks ask", async () => {
  const { dir, calls } = stubClaude();
  const version = claudeVersionOnce(join(dir, "claude"));
  const v = "2.1.332 (Claude Code)";
  expect(await Promise.all([version(), version(), version()])).toEqual([v, v, v]);
  expect(runs(calls)).toBe(1);
  expect(await checkClaude(version)).toEqual({ ok: true, label: "claude 2.1.332 (Claude Code)" });
  expect((await checkClaude(claudeVersionOnce(null))).ok).toBe(false);
});

test("doctor prints sections, ends every warn/FAIL with a Fix, and spawns claude once", () => {
  const { dir, calls } = stubClaude();
  // doctor adds a "Leftover processes" section when the host runs a QA browser; an empty `ps` keeps this test off the machine's process list.
  writeFileSync(join(dir, "ps"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const env = {
    ...process.env, HOME: ctx.home, CLAUDE_CONFIG_DIR: ctx.claude, CLAUDE_MANAGER_HOME: ctx.app,
    PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`,
  };
  const proc = Bun.spawnSync([process.execPath, "src/cli.ts", "doctor"], { env, timeout: 30_000 });
  const out = proc.stdout.toString();
  expect(out.split("\n").filter((l) => /^\S/.test(l))).toEqual(["Claude Code", "Install", "Model routing", "Protection", "Manager host", "Smart", "Brain"]);
  const flagged = out.split("\n").filter((l) => /^ {2}(warn|FAIL)/.test(l));
  expect(flagged.length).toBeGreaterThan(0); // not installed, no policy
  for (const line of flagged) expect(line).toMatch(/Fix: /);
  expect(out).toContain('not installed yet. Fix: run "claude-manager install"');
  expect(runs(calls)).toBe(1);
});
