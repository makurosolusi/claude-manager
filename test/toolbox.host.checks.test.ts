import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { checkStart, claim } from "../src/toolbox/toolbox.host.checks.ts";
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

const REFUSED = "cannot start inside claude-manager's own data folder";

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
