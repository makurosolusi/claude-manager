import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { projectScopes } from "../src/board/project.scope.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();

function setup() {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const task = (project: string, cwd: string) => upsertTask(db, { project, cwd, title: `in ${cwd}`, source: "owner", managerId: "m" }, "test", 1);
  task("-Work-App", "/Work/App/sub");
  task("-Work-App", "/Work/App");
  task("-work-app", "/work/app");
  task("-Work-Other", "/Work/Other");
  capture(db, { managerId: "m", project: "-Work-Talk", cwd: "/Work/Talk", uuid: "u1", text: "hello", channel: "web" }, 1);
  return db;
}
const sorted = (scopes: { keys: string[] }[]) => scopes.map((s) => [...s.keys].sort().join(" ")).sort();

describe("projectScopes", () => {
  test("two spellings are one project on macOS and Windows, two on Linux", () => {
    const db = setup();
    for (const platform of ["darwin", "win32"]) expect(sorted(projectScopes(db, { all: true }, [], platform))).toEqual(["-Work-App -work-app", "-Work-Other", "-Work-Talk"]);
    expect(sorted(projectScopes(db, { all: true }, [], "linux"))).toEqual(["-Work-App", "-Work-Other", "-Work-Talk", "-work-app"]);
    expect(sorted(projectScopes(db, { project: "-WORK-APP" }, [], "darwin"))).toEqual(["-Work-App -work-app"]);
    expect(sorted(projectScopes(db, { project: "-work-app" }, [], "linux"))).toEqual(["-work-app"]);
  });

  test("the root is the folder the key was made from, not a subfolder", () => {
    const [one] = projectScopes(setup(), { project: "-Work-App" }, [], "darwin");
    expect(one!.place).toEqual({ root: "/Work/App", name: "App" });
  });

  test("all leaves out hidden projects, however they are spelled; naming one still reads it", () => {
    const db = setup();
    expect(sorted(projectScopes(db, { all: true }, ["/WORK/APP", "/Work/Talk"], "darwin"))).toEqual(["-Work-Other"]);
    expect(projectScopes(db, { all: true }, ["/Work"], "linux").map((s) => s.place.root)).toEqual(["/work/app"]);
    expect(projectScopes(db, { project: "-Work-Other" }, ["/Work"], "darwin")).toHaveLength(1);
  });
});
