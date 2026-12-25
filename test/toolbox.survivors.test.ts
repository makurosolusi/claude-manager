import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMarked, makeMark } from "../src/toolbox/confine.survivors";
import { runTool } from "../src/toolbox/toolbox.run";
import { confinedArgv, toolboxDeps } from "../src/toolbox/toolbox.spawn";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw new Error(`cannot ask about process ${pid}`, { cause: err });
  }
};

/** Leaves the group, notes its pid, and would write `late.N` after the run is over. */
const ESCAPE = `
for n in 1 2 3 4 5; do
  /usr/bin/perl -MPOSIX -e 'exit if fork; POSIX::setsid(); open P, ">", "pid.$ARGV[0]"; print P $$; close P; close STDOUT; close STDERR; sleep 2; open L, ">", "late.$ARGV[0]"' $n
done
while [ $(ls pid.* | wc -l) -lt 5 ]; do sleep 0.02; done
`;

describe.skipIf(process.platform !== "darwin")("processes that left the group", () => {
  test("the mark is true of this run's processes and of no other", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "toolbox-mark-")));
    const [mine, other] = [await makeMark(), await makeMark()];
    const spec = { runtime: process.execPath, toolDir: root, workDir: root, grant: { project: "none" as const, network: false }, mark: mine.path };
    const child = Bun.spawn(await confinedArgv(toolboxDeps, spec, ["/bin/sleep", "5"]), { cwd: root });
    try {
      for (let i = 0; i < 100 && !isMarked(child.pid, mine.path); i++) await Bun.sleep(20);
      expect(isMarked(child.pid, mine.path)).toBe(true);
      expect(isMarked(child.pid, other.path)).toBe(false);
      expect(isMarked(process.pid, mine.path)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      await mine.remove();
      await other.remove();
      await rm(root, { recursive: true, force: true });
    }
  });

  // Asks only, kills nothing: with a wrong answer here every program of the user would count as the run's.
  test("a mark that lost its neighbour or itself is true of nobody", async () => {
    const bystander = Bun.spawn(["/bin/sleep", "10"]);
    const mark = await makeMark();
    try {
      await rm(`${mark.path}-not`);
      expect(isMarked(bystander.pid, mark.path)).toBe(false);
      expect(isMarked(process.pid, mark.path)).toBe(false);
      await rm(mark.path);
      expect(isMarked(bystander.pid, mark.path)).toBe(false);
    } finally {
      bystander.kill("SIGKILL");
      await bystander.exited;
      await mark.remove();
    }
  });

  test("a clean-up that fails after the script ran is not told as a run that never was", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "toolbox-clean-")));
    try {
      const [toolDir, workDir] = ["tool", "work"].map((n) => join(root, n)) as [string, string];
      for (const dir of [toolDir, workDir]) await mkdir(dir);
      await Bun.write(join(toolDir, "a.sh"), "echo x > did\n");
      const sweep = async (mark: string) => {
        if (existsSync(join(workDir, "did"))) throw new Error("no list");
        return toolboxDeps.sweep(mark);
      };
      const input = { entry: join(toolDir, "a.sh"), toolDir, workDir, args: [], grant: { project: "none" as const, network: false }, timeoutMs: 8_000, maxOutput: 4_000 };
      expect(await runTool(input, { ...toolboxDeps, sweep })).toMatchObject({ kind: "refused", detail: expect.stringContaining("no list"), ran: true });
      const spawn = () => { throw new Error("no spawn"); };
      const never = await runTool(input, { ...toolboxDeps, spawn });
      expect(never).toMatchObject({ kind: "refused" });
      expect(never).not.toHaveProperty("ran", true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("children that called setsid do not outlive the run", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "toolbox-setsid-")));
    try {
      const [toolDir, workDir] = ["tool", "work"].map((n) => join(root, n)) as [string, string];
      for (const dir of [toolDir, workDir]) await mkdir(dir);
      await Bun.write(join(toolDir, "escape.sh"), ESCAPE);
      const r = await runTool({ entry: join(toolDir, "escape.sh"), toolDir, workDir, args: [], grant: { project: "none", network: false }, timeoutMs: 8_000, maxOutput: 4_000 });
      expect(r).toMatchObject({ kind: "ran", exitCode: 0, survivors: [] });
      const pids = await Promise.all([1, 2, 3, 4, 5].map(async (n) => Number(await Bun.file(join(workDir, `pid.${n}`)).text())));
      expect(pids.every((pid) => pid > 1)).toBe(true);
      await Bun.sleep(2_500);
      expect(pids.filter(alive)).toEqual([]);
      expect([1, 2, 3, 4, 5].filter((n) => existsSync(join(workDir, `late.${n}`)))).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
});
