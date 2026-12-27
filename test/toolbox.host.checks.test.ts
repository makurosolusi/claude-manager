import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { checkStart, claim } from "../src/toolbox/toolbox.host.checks.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, permit, projectDir, reachOf } from "./toolbox.fixture.ts";

const ctx = useTempHome();

/** Checks the start of tool `t1`, made and started in `cwd`, as the host does for `tools run`. */
function start(cwd: string, project: "none" | "read" | "change") {
  makeTool("t1", { cwd, reach: reachOf({ project }) });
  const argv = ["run", "t1", "--"];
  permit(argv, cwd);
  const { permit: claimed, words } = claim("run", argv, cwd);
  return checkStart(claimed, words);
}

test("a tool the owner archives while the caller's role is read does not start; his no to sharing stops nothing at home", async () => {
  const cwd = projectDir(ctx.home);
  let started = 0;
  const host = toolboxHost({ log: () => {}, run: async () => {
    started++;
    return { kind: "ran", exitCode: 0, stdout: "", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] };
  } });
  const run = (id: string) => {
    const argv = ["run", id, "--"];
    permit(argv, cwd, { agentId: "w1", agentType: "coder" });
    return host.handlers["tools.run"]({ argv, cwd }, { onClose: () => {} });
  };
  for (const [id, event, want] of [["t1", "archived", { refused: "tool t1 is archived." }], ["t2", "approved", { exitCode: 0 }]] as const) {
    makeTool(id, { cwd, reach: reachOf({ project: "change" }) });
    expect(await run(id)).toMatchObject({ exitCode: 0 });
    const reply = run(id); // now at the first await: the role is being read
    const { version, project, sha256, reach } = readHistory(id).events[0]!;
    recordHistory(id, (announce) => appendEvent({ id, version, event, by: { agentType: "owner", managerId: "", device: "d" }, project, why: "a test", sha256, reach, ok: false }, announce));
    expect(await reply).toMatchObject(want);
  }
  expect(started).toBe(3);
});

const REFUSED ="cannot start inside claude-manager's own data folder";

describe("a tool that works on the project and the app's data folder", () => {
  for (const reach of ["read", "change"] as const) {
    test(`project ${reach}: refused in the folder itself`, async () => {
      await expect(start(projectDir(ctx.home, ".claude-manager"), reach)).rejects.toThrow(REFUSED);
    });

    test(`project ${reach}: refused in a folder inside`, async () => {
      await expect(start(projectDir(ctx.app, "central"), reach)).rejects.toThrow(REFUSED);
    });
  }

  test("refused through a link from outside", async () => {
    mkdirSync(join(ctx.app, "central"), { recursive: true });
    const link = join(ctx.home, "innocent");
    symlinkSync(join(ctx.app, "central"), link);
    await expect(start(link, "change")).rejects.toThrow(REFUSED);
  });

  test("refused in a project that holds the folder", async () => {
    await expect(start(projectDir(ctx.home, "."), "read")).rejects.toThrow("nor in a folder that holds it");
  });

  test("a neighbour whose name only starts the same is an ordinary project", async () => {
    const cwd = projectDir(ctx.home, ".claude-manager-notes");
    mkdirSync(ctx.app, { recursive: true });
    expect(await start(cwd, "change")).toMatchObject({ projectRoot: cwd });
  });

  test("project none may start inside", async () => {
    expect(await start(projectDir(ctx.app, "central"), "none")).toMatchObject({ id: "t1" });
  });
});
