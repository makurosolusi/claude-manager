import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { FOLDER_ID_MS, forgetFolderIds, listedSpelling } from "../src/server/folder.spelling.ts";
import { outsideNow, resetAgentsCache } from "../src/server/managers.service.ts";
import { call, h, HANDLERS, record, req, useManagersApi } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// T-1826: a chat started under another spelling of its project's folder is told by the spelling the projects list has.

const temp = useTempHome();
const home = () => temp.home;
useManagersApi();
beforeEach(forgetFolderIds);

/** One folder under two names, as a disk that ignores letter case has it; a symlink gives that on every system. */
function twoNames(): { listed: string; other: string } {
  const listed = join(home(), "projects", "app"), other = join(home(), "Other");
  mkdirSync(join(listed, "src"), { recursive: true });
  symlinkSync(join(home(), "projects"), other);
  return { listed, other: join(other, "app") };
}

describe("listedSpelling", () => {
  test("the folder and what is in it, in the list's spelling; one that is in no listed folder, or gone, as given", async () => {
    const { listed, other } = twoNames();
    const spelled = listedSpelling([listed]);
    expect(await Promise.all([other, join(other, "src"), join(other, "gone"), listed, join(listed, "src"), home(), "/gone/x"].map(spelled)))
      .toEqual([listed, join(listed, "src"), join(listed, "gone"), listed, join(listed, "src"), home(), "/gone/x"]);
  });
  test("a folder is looked up again after a while, not on every read", async () => {
    const { listed, other } = twoNames();
    expect(await listedSpelling([listed], 0)("/late/app")).toBe("/late/app");
    const late = join(home(), "late");
    expect(await listedSpelling([listed], 0)(late)).toBe(late);
    symlinkSync(listed, late);
    expect(await listedSpelling([listed], 1)(late)).toBe(late);
    expect(await listedSpelling([listed], FOLDER_ID_MS)(late)).toBe(listed);
    expect(await listedSpelling([listed], FOLDER_ID_MS)(other)).toBe(listed);
  });
});

describe("what the page is sent", () => {
  const list = (cwd: string) => h.db.run("INSERT INTO sessions (id, project_cwd, title, last_ts) VALUES ('s1', ?, 'one', ?)", [cwd, new Date().toISOString()]);

  test("a manager's folder", async () => {
    const { listed, other } = twoNames();
    list(listed);
    const hosted = spyOn(HANDLERS, "list" as never).mockImplementation((() => ({ managers: [record({ cwd: other })] })) as never);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const r = await call(req("GET", "/api/managers"));
    warn.mockRestore();
    hosted.mockRestore();
    expect((r.body.managers as { cwd: string }[]).map((m) => m.cwd)).toEqual([listed]);
  });
  test("a terminal session's folder", async () => {
    const { listed, other } = twoNames();
    list(listed);
    resetAgentsCache(async () => [{ id: "t1", sessionId: "t1", cwd: other, status: "idle" }]); // test-only runner
    expect((await outsideNow(h.db)).find((o) => o.sessionId === "t1")?.cwd).toBe(listed);
    resetAgentsCache();
  });
});
