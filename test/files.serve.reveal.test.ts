import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { makeRevealModule, openCommand } from "../src/server/files.reveal.api.ts";
import type { Root } from "../src/server/files.serve.roots.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

/** A project folder with a note, a script, a sub folder and a link out; a module that records the command it would run. */
function rig(platform = "darwin", exit = 0) {
  const proj = join(realpathSync(ctx.home), "proj");
  const outside = join(realpathSync(ctx.home), "outside");
  for (const d of [join(proj, "sub"), outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(proj, "note.md"), "# hi");
  writeFileSync(join(proj, "run.command"), "echo hi");
  writeFileSync(join(outside, "x.txt"), "no");
  symlinkSync(outside, join(proj, "out"));
  const roots: Root[] = [{ raw: join(ctx.home, "proj"), real: proj, project: true }];
  const ran: string[][] = [];
  const mk = (os: string, code: number) => makeRevealModule(async () => roots, async (argv) => { ran.push(argv); return code; }, os);
  return { proj, outside, ran, mod: mk(platform, exit), mk };
}

const post = async (mod: ReturnType<typeof rig>["mod"], body: unknown, over: { headers?: Record<string, string>; session?: typeof RW; agent?: boolean } = {}) => {
  const req = new Request(`${BASE}/api/files/reveal`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers }, body: JSON.stringify(body) });
  if (over.agent) markActor(req, "manager:abcdef123456");
  return mod.write(req, undefined as never, "/api/files/reveal", over.session ?? RW, PORT);
};

describe("the command", () => {
  test("an argument list per platform; revealing a folder opens it", () => {
    expect(openCommand("reveal", "/a/b.txt", false, "darwin")).toEqual(["open", "-R", "/a/b.txt"]);
    expect(openCommand("open", "/a/b.txt", false, "darwin")).toEqual(["open", "/a/b.txt"]);
    expect(openCommand("reveal", "/a", true, "darwin")).toEqual(["open", "/a"]);
    expect(openCommand("reveal", "/a/b.txt", false, "linux")).toEqual(["xdg-open", "/a"]);
    expect(openCommand("open", "/a/b.txt", false, "linux")).toEqual(["xdg-open", "/a/b.txt"]);
    expect(openCommand("reveal", "/a/b.txt", false, "freebsd")).toBeNull();
  });

  test("a path with spaces and shell characters stays one argument", () => {
    expect(openCommand("reveal", "/a/b c; rm -rf ~/$(x).txt", false, "darwin")).toEqual(["open", "-R", "/a/b c; rm -rf ~/$(x).txt"]);
  });
});

describe("POST /api/files/reveal", () => {
  test("reveals and opens a file inside a project", async () => {
    const { proj, ran, mod } = rig();
    expect((await post(mod, { path: join(proj, "note.md"), action: "reveal" })).status).toBe(200);
    expect((await post(mod, { path: join(proj, "note.md"), action: "open" })).status).toBe(200);
    expect(ran).toEqual([["open", "-R", join(proj, "note.md")], ["open", join(proj, "note.md")]]);
  });

  test("a folder is revealed, never opened; an app bundle (a folder) the same", async () => {
    const { proj, ran, mod } = rig();
    mkdirSync(join(proj, "Evil.app", "Contents"), { recursive: true });
    for (const dir of ["sub", "Evil.app"]) expect((await post(mod, { path: join(proj, dir), action: "open" })).status).toBe(400);
    expect((await post(mod, { path: join(proj, "Evil.app"), action: "reveal" })).status).toBe(200);
    expect(ran).toEqual([["open", join(proj, "Evil.app")]]);
  });

  test("scripts and other programs are revealed, never opened (.command, .js, .py, .sh, .ts, .rb, .mjs, .pkg, .dmg)", async () => {
    const { proj, ran, mod } = rig();
    for (const name of ["run.command", "a.js", "b.py", "c.sh", "d.ts", "e.rb", "f.mjs", "g.pkg", "h.dmg"]) {
      writeFileSync(join(proj, name), "x");
      expect([name, (await post(mod, { path: join(proj, name), action: "open" })).status]).toEqual([name, 400]);
    }
    expect((await post(mod, { path: join(proj, "b.py"), action: "reveal" })).status).toBe(200);
    expect(ran).toEqual([["open", "-R", join(proj, "b.py")]]);
  });

  test("outside the folders, through a link out, traversal, missing: nothing runs", async () => {
    const { proj, outside, ran, mod } = rig();
    const status = async (path: string) => (await post(mod, { path, action: "reveal" })).status;
    expect(await status(join(outside, "x.txt"))).toBe(403);
    expect(await status(join(proj, "out", "x.txt"))).toBe(403);
    expect(await status(`${proj}/../outside/x.txt`)).toBe(400);
    expect(await status(join(proj, "gone.md"))).toBe(404);
    expect(await status("/etc/hosts")).toBe(403);
    expect(ran).toEqual([]);
  });

  test("bad body: 400", async () => {
    const { proj, mod } = rig();
    expect((await post(mod, { action: "open" })).status).toBe(400);
    expect((await post(mod, { path: join(proj, "note.md"), action: "delete" })).status).toBe(400);
  });

  test("not the owner's page on this computer: wrong origin, no token, read-only, a proxy in front, an agent", async () => {
    const { proj, ran, mod } = rig();
    const body = { path: join(proj, "note.md"), action: "reveal" };
    expect((await post(mod, body, { headers: { origin: "http://evil.test" } })).status).toBe(403);
    expect((await post(mod, body, { headers: { "x-cm-token": "x".repeat(64) } })).status).toBe(403);
    expect((await post(mod, body, { session: RO })).status).toBe(403);
    expect((await post(mod, body, { headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(403);
    expect((await post(mod, body, { agent: true })).status).toBe(403);
    expect(ran).toEqual([]);
  });

  test("a platform with no opener is 501; a failing command is 502 with its name", async () => {
    const { proj, mk } = rig();
    const body = { path: join(proj, "note.md"), action: "reveal" };
    expect((await post(mk("freebsd", 0), body)).status).toBe(501);
    const failing = await post(mk("darwin", 1), body);
    expect(failing.status).toBe(502);
    expect(((await failing.json()) as { error: string }).error).toContain("open exited with 1");
  });
});
