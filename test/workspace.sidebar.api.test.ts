import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { branchOfHead, GIT_CONCURRENCY, gitChips, gitRunning, readGit } from "../src/server/workspace.git.ts";
import { sidebarModule, SIDEBAR_PATH, GIT_PATH } from "../src/server/workspace.sidebar.api.ts";
import { LIMITS, parseDoc, sidebarPath } from "../src/server/workspace.sidebar.store.ts";
import { SIDEBAR_MAX_BYTES } from "../src/server/workspace.sidebar.types.ts";
import { BASE, get, makeProject, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { expectMode } from "./test.platform.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
afterEach(() => setPrivacy(false));

const doc = (over: Record<string, unknown> = {}) => ({ v: 1, groups: [{ id: "g1", name: "Work", color: "blue" }], order: [], member: {}, pins: [], pinnedChats: [], seen: {}, ...over });
const request = (body: unknown, etag: string | null, o: { origin?: string; agent?: boolean } = {}) => {
  const req = new Request(`${BASE}${SIDEBAR_PATH}`, {
    method: "PUT", body: JSON.stringify(body),
    headers: { origin: o.origin ?? BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...(etag === null ? {} : { "if-match": etag }) },
  });
  if (o.agent) markActor(req, "manager:abc");
  return req;
};
const put = async (body: unknown, etag: string | null, o: { origin?: string; agent?: boolean; session?: typeof RW } = {}) => {
  const res = await sidebarModule.write(request(body, etag, o), undefined as never, SIDEBAR_PATH, o.session ?? RW, PORT);
  return { status: res.status, body: (await res.json()) as any };
};
const read = async () => (await (await get(sidebarModule, undefined as never, SIDEBAR_PATH)).json()) as any;

describe("PUT/GET /api/workspace/sidebar", () => {
  test("an empty store reads as empty with etag none; a PUT with it saves, returns a new etag, and a stale etag is 412", async () => {
    const first = await read();
    expect(first).toEqual({ doc: { v: 1, groups: [], order: [], chatOrder: {}, member: {}, pins: [], pinnedChats: [], hidden: [], alias: {}, removed: [], seen: {} }, etag: "none" });
    const saved = await put(doc(), "none");
    expect(saved.status).toBe(200);
    expect(saved.body.doc.groups).toEqual([{ id: "g1", name: "Work", color: "blue" }]);
    expect(saved.body.etag).not.toBe("none");
    expect((await read()).etag).toBe(saved.body.etag);
    expect((await put(doc({ groups: [] }), "none")).status).toBe(412);
    expect((await put(doc({ groups: [] }), `"${saved.body.etag}"`)).status).toBe(200); // a quoted ETag works as sent back
    expectMode(sidebarPath(), 0o600);
  });

  test("If-Match is required, writes need the token and origin, read-only refuses, and an agent may not change it", async () => {
    expect((await put(doc(), null)).status).toBe(428);
    expect((await put(doc(), "none", { origin: "https://evil.example.test" })).status).toBe(403); // test-only origin
    expect((await put(doc(), "none", { session: RO })).status).toBe(403);
    const agent = await put(doc(), "none", { agent: true });
    expect(agent.status).toBe(403);
    expect(agent.body.error).toContain("Only the owner");
    expect((await read()).etag).toBe("none");
  });

  test("bad shapes are 400 with the field named; dangling group refs are dropped; seen is capped to the newest", async () => {
    expect((await put({ groups: [{ id: "a b", name: "x", color: "blue" }] }, "none")).status).toBe(400);
    const badColor = await put({ groups: [{ id: "g", name: "x", color: "plaid" }] }, "none");
    expect(badColor.body.error).toContain("colour");
    expect((await put({ groups: [{ id: "g", name: " ", color: "red" }] }, "none")).body.error).toContain("name");
    expect((await put({ groups: [{ id: "g", name: "a", color: "red" }, { id: "g", name: "b", color: "red" }] }, "none")).body.error).toContain("twice");
    expect((await put({ order: "x" }, "none")).status).toBe(400);
    const ok = await put(doc({ member: { "/p/a": "g1", "/p/b": "gone" } }), "none");
    expect(ok.body.doc.member).toEqual({ "/p/a": "g1" });
    const seen = Object.fromEntries(Array.from({ length: LIMITS.seen + 5 }, (_, i) => [`c${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()]));
    const capped = parseDoc({ seen: { ...seen, unread: "" } }).seen;
    expect(Object.keys(capped)).toHaveLength(LIMITS.seen);
    expect(capped.unread).toBe(""); // marked unread is kept as newest
    expect(capped.c0).toBeUndefined(); // oldest look dropped
  });

  test("privacy mode masks project paths on the way out and maps them back on PUT; group names show", async () => {
    const real = join(ctx.home, "code", "acme");
    const first = await put(doc({ order: [real], pins: [real], member: { [real]: "g1" } }), "none");
    setPrivacy(true);
    const masked = await read();
    const shown = join("~", "code", "acme"); // displayPath keeps the host's separator: `~\code\acme` on Windows
    expect(masked.doc.order).toEqual([shown]);
    expect(masked.doc.member).toEqual({ [shown]: "g1" });
    expect(masked.doc.groups[0].name).toBe("Work");
    expect(JSON.stringify(masked)).not.toContain(ctx.home);
    const back = await put({ ...masked.doc, pins: [] }, masked.etag);
    expect(back.status).toBe(200);
    expect(first.body.etag).not.toBe(back.body.etag);
    const stored = JSON.parse(readFileSync(sidebarPath(), "utf8"));
    expect(stored.order).toEqual([real]);
    expect(stored.member).toEqual({ [real]: "g1" });
  });

  test("a broken file reads as empty instead of failing the Workspace", async () => {
    mkdirSync(join(ctx.home, ".claude-manager"), { recursive: true });
    writeFileSync(sidebarPath(), "{not json");
    const r = await read();
    expect(r.doc.groups).toEqual([]);
    expect((await put(doc(), r.etag)).status).toBe(200);
  });
});

describe("git chips", () => {
  test("branch from HEAD, detached as a short sha, a linked worktree names its main checkout", () => {
    expect(branchOfHead("ref: refs/heads/feat/x\n")).toBe("feat/x");
    expect(branchOfHead("0123456789abcdef\n")).toBe("0123456");
    expect(branchOfHead(null)).toBeNull();
    const repo = join(ctx.home, "code", "repo");
    mkdirSync(join(repo, ".git", "worktrees", "wt1"), { recursive: true });
    writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(repo, ".git", "worktrees", "wt1", "HEAD"), "ref: refs/heads/feat/side\n");
    const wt = join(ctx.home, "code", "wt1");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "wt1")}\n`);
    expect(readGit(repo)).toEqual({ branch: "main", main: true, repo: null });
    expect(readGit(wt)).toEqual({ branch: "feat/side", main: false, repo });
    expect(readGit(join(ctx.home, "code"))).toBeNull();
  });

  test("GET /api/workspace/git returns a chip per known project, cached until fresh=1", async () => {
    const { db, cwd } = makeProject(ctx.home, "chips");
    writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
    const body = (await (await get(sidebarModule, db, GIT_PATH)).json()) as any;
    expect(body.chips[cwd]).toMatchObject({ branch: "main", main: true, repo: null });
    writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/next\n");
    expect((await gitChips([cwd])).get(cwd)?.branch).toBe("main"); // cached
    expect((await gitChips([cwd], true, Date.now() + 6_000)).get(cwd)?.branch).toBe("next"); // fresh re-reads chips older than 5 s
  });
});

describe("size caps", () => {
  const long = (i: number, len = LIMITS.key) => `/p/${String(i).padStart(6, "0")}`.padEnd(len, "x");
  test("a document at every limit with the longest keys still saves under the body cap; past the cap is 413", async () => {
    const groups = Array.from({ length: LIMITS.groups }, (_, i) => ({ id: `g${i}`, name: "N".repeat(LIMITS.name), color: "blue" }));
    const projects = Array.from({ length: LIMITS.projects }, (_, i) => long(i));
    const seen = Object.fromEntries(Array.from({ length: LIMITS.seen }, (_, i) => [`c${i}`.padEnd(LIMITS.chat, "c"), new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()]));
    const big = { v: 1, groups, order: projects, member: Object.fromEntries(projects.map((p) => [p, "g0"])), pins: projects.slice(0, LIMITS.pins),
      pinnedChats: Object.keys(seen).slice(0, LIMITS.pins), seen };
    const size = JSON.stringify(big).length;
    expect(size).toBeLessThan(SIDEBAR_MAX_BYTES);
    expect(size).toBeGreaterThan(256 * 1024); // the old 64 KB default would have refused it
    const saved = await put(big, "none");
    expect(saved.status).toBe(200);
    expect(Object.keys(saved.body.doc.seen)).toHaveLength(LIMITS.seen);
    const tooBig = await put({ ...big, junk: "x".repeat(SIDEBAR_MAX_BYTES) }, saved.body.etag);
    expect(tooBig.status).toBe(413);
  });

  test("past the caps old entries are trimmed instead of refused: seen keeps the newest looks, lists the first entries", async () => {
    const seen = Object.fromEntries(Array.from({ length: LIMITS.seen + 50 }, (_, i) => [`c${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()]));
    const order = Array.from({ length: LIMITS.projects + 20 }, (_, i) => `/p/${i}`);
    const r = await put(doc({ seen, order, pins: order }), "none");
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.doc.seen)).toHaveLength(LIMITS.seen);
    expect(r.body.doc.seen.c0).toBeUndefined();
    expect(r.body.doc.seen[`c${LIMITS.seen + 49}`]).toBeDefined();
    expect(r.body.doc.order).toHaveLength(LIMITS.projects);
    expect(r.body.doc.pins).toHaveLength(LIMITS.pins);
  });
});

describe("git refresh limits", () => {
  test("at most GIT_CONCURRENCY git processes at once; one read per folder shared by concurrent asks; fresh skips chips under 5 s", async () => {
    const repos = Array.from({ length: 14 }, (_, i) => {
      const r = join(ctx.home, "repos", `r${i}`);
      mkdirSync(join(r, ".git"), { recursive: true });
      writeFileSync(join(r, ".git", "HEAD"), "ref: refs/heads/main\n");
      return r;
    });
    let peak = 0;
    const timer = setInterval(() => { peak = Math.max(peak, gitRunning()); }, 1);
    const [a, b] = await Promise.all([gitChips(repos, true), gitChips(repos, true)]);
    clearInterval(timer);
    expect(peak).toBeLessThanOrEqual(GIT_CONCURRENCY);
    expect(a.get(repos[0]!)).toBe(b.get(repos[0]!)!); // the same object: one shared read
    writeFileSync(join(repos[0]!, ".git", "HEAD"), "ref: refs/heads/next\n");
    expect((await gitChips([repos[0]!], true)).get(repos[0]!)?.branch).toBe("main"); // read under 5 s ago
    expect((await gitChips([repos[0]!], true, Date.now() + 6_000)).get(repos[0]!)?.branch).toBe("next");
  });
});
