import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { worktreeModule, WORKTREE_PATH } from "../src/server/workspace.worktree.api.ts";
import { checkRemovable } from "../src/server/workspace.worktree.ts";
import { BASE, get, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { openDb } from "../src/db/db.schema.ts";

const ctx = useTempHome();
let dbs: ReturnType<typeof openDb>[] = [];
afterEach(() => { for (const d of dbs) d.close(); dbs = []; });

const sh = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@example.test", "-c", "user.name=t", "-C", cwd, ...args], { stderr: "pipe" }); // test-only identity
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

/** A repo under the temp home with one commit and a worktree on branch `feat`, both registered as known projects. */
function repo() {
  const main = join(ctx.home, "code", "app");
  Bun.spawnSync(["mkdir", "-p", main]);
  sh(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, "a.txt"), "a");
  sh(main, "add", "."); sh(main, "commit", "-q", "-m", "init");
  const wt = join(ctx.home, "code", "app-wt");
  sh(main, "worktree", "add", "-q", "-b", "feat", wt);
  const db = openDb();
  dbs.push(db);
  for (const [i, cwd] of [main, wt].entries()) db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES (?, ?, ?)", [`s${i}`, cwd, new Date().toISOString()]);
  return { main, wt, db };
}

const post = async (db: ReturnType<typeof openDb>, root: string, o: { agent?: boolean; session?: typeof RW } = {}) => {
  const req = new Request(`${BASE}${WORKTREE_PATH}`, { method: "POST", body: JSON.stringify({ root }), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } });
  if (o.agent) markActor(req, "manager:abc");
  const res = await worktreeModule.write(req, db, WORKTREE_PATH, o.session ?? RW, PORT);
  return { status: res.status, body: (await res.json()) as any };
};
const check = async (db: ReturnType<typeof openDb>, root: string) => (await (await get(worktreeModule, db, `${WORKTREE_PATH}?root=${encodeURIComponent(root)}`)).json()) as any;

describe("remove worktree guard", () => {
  test("a clean worktree with no commits of its own can be removed, and the folder goes", async () => {
    const { wt, db } = repo();
    expect(await check(db, wt)).toEqual({ removable: true });
    const done = await post(db, wt);
    expect(done.status).toBe(200);
    expect(existsSync(wt)).toBe(false);
  });

  test("a worktree whose commits are merged into the main branch can be removed", async () => {
    const { main, wt } = repo();
    writeFileSync(join(wt, "b.txt"), "b");
    sh(wt, "add", "."); sh(wt, "commit", "-q", "-m", "feat work");
    expect((await checkRemovable(wt)).ok).toBe(false);
    sh(main, "merge", "-q", "feat");
    expect((await checkRemovable(wt)).ok).toBe(true);
  });

  test("a dirty worktree (changed or untracked file) is refused with the reason, and nothing is removed", async () => {
    const { wt, db } = repo();
    writeFileSync(join(wt, "scratch.txt"), "x");
    const c = await check(db, wt);
    expect(c.removable).toBe(false);
    expect(c.reason).toContain("uncommitted");
    const res = await post(db, wt);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("uncommitted");
    expect(existsSync(wt)).toBe(true);
  });

  test("ignored files that would be deleted refuse the removal; rebuildable folders alone do not", async () => {
    const { main, wt, db } = repo();
    writeFileSync(join(main, ".gitignore"), ".env\nnode_modules/\n");
    sh(main, "add", "."); sh(main, "commit", "-q", "-m", "ignore");
    sh(wt, "merge", "-q", "main");
    Bun.spawnSync(["mkdir", "-p", join(wt, "node_modules", "x")]);
    writeFileSync(join(wt, "node_modules", "x", "i.js"), "1");
    expect((await check(db, wt)).removable).toBe(true);
    writeFileSync(join(wt, ".env"), "SECRET=1");
    const c = await check(db, wt);
    expect(c.removable).toBe(false);
    expect(c.reason).toContain(".env");
    expect((await post(db, wt)).status).toBe(409);
    expect(existsSync(join(wt, ".env"))).toBe(true);
  });

  test("an unmerged branch is refused", async () => {
    const { wt, db } = repo();
    writeFileSync(join(wt, "b.txt"), "b");
    sh(wt, "add", "."); sh(wt, "commit", "-q", "-m", "unmerged");
    expect((await check(db, wt)).reason).toContain("not merged");
    expect((await post(db, wt)).status).toBe(409);
    expect(existsSync(wt)).toBe(true);
  });

  test("the main checkout is never removable", async () => {
    const { main, db } = repo();
    expect((await post(db, main)).status).toBe(409);
    expect(existsSync(main)).toBe(true);
  });

  test("an agent's request and a read-only page are refused before git runs", async () => {
    const { wt, db } = repo();
    const agent = await post(db, wt, { agent: true });
    expect(agent.status).toBe(403);
    expect(agent.body.error).toContain("Only the owner");
    expect((await post(db, wt, { session: RO })).status).toBe(403);
    expect(existsSync(wt)).toBe(true);
  });
});
