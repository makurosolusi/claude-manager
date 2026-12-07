import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { knownProjects } from "../src/claude/claude.projects.ts";
import { addOpenedFolder } from "../src/claude/projects.opened.ts";
import { markActor } from "../src/server/access.guard.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { sidebarModule, SIDEBAR_PATH } from "../src/server/workspace.sidebar.api.ts";
import { loadSidebar, unremoveProject } from "../src/server/workspace.sidebar.store.ts";
import { BASE, get, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const put = async (body: unknown, etag: string, agent = false) => {
  const req = new Request(`${BASE}${SIDEBAR_PATH}`, { method: "PUT", body: JSON.stringify(body), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag } });
  if (agent) markActor(req, "manager:abc");
  const res = await sidebarModule.write(req, undefined as never, SIDEBAR_PATH, RW, PORT);
  return { status: res.status, body: (await res.json()) as any };
};
const read = async () => (await (await get(sidebarModule, undefined as never, SIDEBAR_PATH)).json()) as any;
const folder = (name: string) => { const p = join(ctx.home, name); mkdirSync(p, { recursive: true }); return p; };
const db = () => { const d = new Database(":memory:"); d.exec("CREATE TABLE sessions (project_cwd TEXT, last_ts TEXT)"); return d; };

describe("project alias and removal in the sidebar store", () => {
  test("alias and removed round-trip through PUT; a bad alias is a 400 naming the field", async () => {
    const saved = await put({ alias: { "/p/api": "  Billing API  " }, removed: ["/p/old"] }, "none");
    expect(saved.status).toBe(200);
    expect(saved.body.doc.alias).toEqual({ "/p/api": "Billing API" });
    expect(saved.body.doc.removed).toEqual(["/p/old"]);
    expect((await read()).doc.alias["/p/api"]).toBe("Billing API");
    const bad = await put({ alias: { "/p/api": " " } }, saved.body.etag);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("alias");
  });

  test("an agent may not rename or remove (403), and the stored document stays as it was", async () => {
    const res = await put({ removed: ["/p/api"] }, "none", true);
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("Only the owner");
    expect((await read()).doc.removed).toEqual([]);
  });

  test("privacy mode masks alias and removed keys, and a PUT maps them back to real paths", async () => {
    const real = folder("secret-proj");
    setPrivacy(true);
    try {
      const first = await put({ alias: { [real]: "Mine" }, removed: [real] }, "none");
      expect(first.body.doc.removed[0]).not.toBe(real);
      expect(Object.keys(first.body.doc.alias)[0]).toBe(first.body.doc.removed[0]);
    } finally { setPrivacy(false); }
    expect(loadSidebar().doc.removed).toEqual([real]);
    expect(loadSidebar().doc.alias).toEqual({ [real]: "Mine" });
  });
});

describe("a removed project leaves the known-projects list", () => {
  test("hidden from knownProjects, the folder untouched; opening it again brings it back", async () => {
    const a = folder("proj-a");
    const b = folder("proj-b");
    addOpenedFolder(a);
    addOpenedFolder(b);
    const d = db();
    expect(knownProjects(d).map((p) => p.cwd).sort()).toEqual([a, b].sort());
    expect((await put({ removed: [a] }, "none")).status).toBe(200);
    expect(knownProjects(d).map((p) => p.cwd)).toEqual([b]);
    expect((await Bun.$`ls -d ${a}`.quiet()).exitCode).toBe(0);
    unremoveProject(a); // Open folder… on it again
    expect(knownProjects(d).map((p) => p.cwd).sort()).toEqual([a, b].sort());
    expect(loadSidebar().doc.removed).toEqual([]);
  });

  test("unremoveProject with no file changes nothing", () => {
    unremoveProject("/nowhere");
    expect(loadSidebar().etag).toBe("none");
  });
});
