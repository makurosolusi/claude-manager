import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { readAsks } from "../src/feedback/feedback.links.ts";
import { projectKey } from "../src/feedback/feedback.project.ts";
import { saveState } from "../src/host/host.state.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { READER_TOKEN_NAME } from "../src/feedback/feedback.types.ts";
import { readVaultValue } from "../src/feedback/feedback.vault.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { SshOpts, SshResult } from "../src/nodes/nodes.ssh.ts";
import { markActor } from "../src/server/access.guard.ts";
import { nodesApiDeps } from "../src/server/nodes.api.ts";
import { call, h, HANDLERS, ID, LAN, LAN_SESSION, PORT, req as baseReq, TOKEN as DASH_TOKEN } from "./managers.api.fixture.ts";
import { FAKE_READER, setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Settings › Feedback API: owner only (409 for an agent), this computer or the owner's tunnel only (403), and no answer
// carries a token. The inbox routes proxy to the server and show only this computer's projects.

const home = useTempHome();
const TOKEN = "Pasted_token-0123456789abcdefXYZ"; // test-only
const realSsh = nodesApiDeps.runSsh;
let fake: Fake;
let restore: () => void;
let sshCalls: { remote: string[]; opts: SshOpts }[];

beforeEach(() => {
  h.db = openDb();
  fake = startFakeServer();
  restore = setupFeedbackEnv(fake.url, {}).restore;
  sshCalls = [];
  nodesApiDeps.runSsh = async (_alias, remote, opts) => { sshCalls.push({ remote, opts }); return { code: 0, stdout: "{}", stderr: "", timedOut: false, authFailed: false } satisfies SshResult; };
});
afterEach(() => { nodesApiDeps.runSsh = realSsh; restore(); fake.stop(); h.db.close(); });

/** A dashboard request; a GET carries the page token as the Settings page sends it. */
const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => baseReq(method, path, body, method === "GET" ? { "x-cm-token": DASH_TOKEN, ...headers } : headers);
const agent = (method: string, path: string, body?: unknown) => { const r = req(method, path, body); markActor(r, "manager:abc"); return r; };
const seedNode = (name: string) => { const d = openNodesDb(); d.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'ok')", [name, `${name}-ssh`]); d.close(); };
/** A project folder with an origin, recorded as a session of this computer; returns its key. */
function seedProject(name: string): string {
  const dir = join(home.home, name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", "config"), `[remote "origin"]\n\turl = https://example.com/org/${name}.git\n`);
  h.db.run("INSERT INTO sessions (id, project_cwd) VALUES (?, ?)", [`s-${name}`, dir]);
  return projectKey(dir);
}

describe("who may use /api/feedback", () => {
  const ROUTES: [string, string, unknown?][] = [
    ["GET", "/api/feedback"], ["PUT", "/api/feedback/token", { token: TOKEN }], ["DELETE", "/api/feedback/token"],
    ["POST", "/api/feedback/test", { which: "url" }], ["POST", "/api/feedback/send", {}],
    ["GET", "/api/feedback/inbox"], ["POST", "/api/feedback/inbox", { id: 1, action: "take" }], ["POST", "/api/feedback/remotes/url", {}],
    ["GET", "/api/feedback/inbox/item?id=1"], ["POST", "/api/feedback/ask", { id: 1 }],
  ];

  test("an agent gets 409 on every route, and nothing is stored or sent", async () => {
    for (const [m, p, b] of ROUTES) expect([m, p, (await call(agent(m, p, b))).status]).toEqual([m, p, 409]);
    expect(await readVaultValue(READER_TOKEN_NAME)).toBeNull();
    expect(sshCalls).toEqual([]);
    expect(fake.actions).toEqual([]);
  });

  test("another machine (LAN, refused before or at the route) or a proxied request is refused", async () => {
    for (const [m, p, b] of ROUTES) {
      expect([m, p, (await call(req(m, p, b, { "x-forwarded-for": "10.0.0.2" }))).status]).toEqual([m, p, 401]); // the access gate: a proxied request must pair first
      const lan = req(m, p, b, { host: `${LAN}:5757`, ...(m === "GET" ? {} : { origin: `http://${LAN}:5757` }) });
      expect([401, 403]).toContain((await call(lan, LAN_SESSION, "192.168.1.30")).status);
    }
    expect(await readVaultValue(READER_TOKEN_NAME)).toBeNull();
  });

  test("the removed device routes are gone (404, or 405 from the write guard) and run nothing", async () => {
    seedNode("noc");
    for (const p of ["/api/feedback/generate", "/api/feedback/remotes/apply", "/api/feedback/role", "/api/feedback/enroll"]) {
      expect([404, 405]).toContain((await call(req("POST", p, {}))).status);
    }
    expect(sshCalls).toEqual([]);
  });
});

describe("the owner's routes", () => {
  test("GET shows the reader state, the projects and the queue, never a token", async () => {
    const key = seedProject("alpha");
    expect((await call(req("PUT", "/api/feedback/token", { token: TOKEN }))).body).toEqual({ saved: true });
    const r = await call(req("GET", "/api/feedback"));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ url: fake.url, reader: { set: true, via: "reader" }, isNode: false, projects: [key], queue: { waiting: 0 } });
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    expect(await readVaultValue(READER_TOKEN_NAME)).toBe(TOKEN);
  });

  test("with no token the view says so, and nothing else is asked of the owner", async () => {
    const r = await call(req("GET", "/api/feedback"));
    expect(r.body).toMatchObject({ reader: { set: false, via: null }, queue: { waiting: 0, reason: null } });
  });

  test("a malformed token is refused without echoing it; DELETE removes the token", async () => {
    const bad = "short,with:" + "x".repeat(20);
    const r = await call(req("PUT", "/api/feedback/token", { which: "reader", token: bad }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).not.toContain(bad);
    expect((await call(req("PUT", "/api/feedback/token", { which: "device", token: TOKEN }))).status).toBe(400);
    await call(req("PUT", "/api/feedback/token", { which: "reader", token: TOKEN }));
    expect(await readVaultValue(READER_TOKEN_NAME)).toBe(TOKEN);
    expect((await call(req("DELETE", "/api/feedback/token"))).body).toEqual({ removed: true });
    expect(await readVaultValue(READER_TOKEN_NAME)).toBeNull();
  });

  test("Test checks the URL live against /health, and a pasted token that the server refuses gives 401", async () => {
    expect((await call(req("POST", "/api/feedback/test", { which: "url" }))).body).toMatchObject({ ok: true, code: "ok" });
    const bad = await call(req("POST", "/api/feedback/test", { which: "reader", token: TOKEN }));
    expect(bad.body).toMatchObject({ ok: false, code: "unauthorized", status: 401 });
    expect(JSON.stringify(bad.body)).not.toContain(TOKEN);
    expect((await call(req("POST", "/api/feedback/test", { which: "reader", token: FAKE_READER }))).body).toMatchObject({ ok: true });
    expect((await call(req("POST", "/api/feedback/test", { which: "url", url: "ftp://x" }))).body).toMatchObject({ code: "bad-url" });
    expect((await call(req("POST", "/api/feedback/test", { which: "device" }))).status).toBe(400);
  });

  test("the inbox asks the server only for this computer's projects, with the token held here", async () => {
    const key = seedProject("alpha");
    seedProject("beta");
    fake.inbox = [{ id: 7, kind: "bug", title: "crash", status: "new", project: key, machine: "m", cmVersion: "1", count: 1, labels: [], claimedBy: null, createdAt: 1, updatedAt: 2 }];
    await call(req("PUT", "/api/feedback/token", { token: FAKE_READER }));
    const r = await call(req("GET", "/api/feedback/inbox?status=new"));
    expect(r.status).toBe(200);
    expect((r.body.items as { id: number }[]).map((i) => i.id)).toEqual([7]);
    expect(fake.queries[0]!.get("status")).toBe("new");
    expect(fake.queries[0]!.get("project")!.split(",")).toContain(key);
    expect(JSON.stringify(r.body)).not.toContain(FAKE_READER);
  });

  test("an inbox with no project known here is empty and asks the server nothing", async () => {
    await call(req("PUT", "/api/feedback/token", { token: FAKE_READER }));
    expect((await call(req("GET", "/api/feedback/inbox"))).body).toEqual({ items: [] });
    expect(fake.queries).toEqual([]);
  });

  test("Take, Release and Resolve reach the server with the reader token; a taken item answers 409 with the holder", async () => {
    await call(req("PUT", "/api/feedback/token", { token: FAKE_READER }));
    expect((await call(req("POST", "/api/feedback/inbox", { id: 5, action: "take" }))).status).toBe(200);
    expect((await call(req("POST", "/api/feedback/inbox", { id: 5, action: "resolve", note: "fixed in 3.23" }))).status).toBe(200);
    expect((await call(req("POST", "/api/feedback/inbox", { id: 5, action: "release" }))).status).toBe(200);
    expect(fake.actions.map((a) => [a.id, a.verb, a.body, a.auth])).toEqual([
      ["5", "claim", {}, `Bearer ${FAKE_READER}`], ["5", "resolve", { note: "fixed in 3.23" }, `Bearer ${FAKE_READER}`], ["5", "release", {}, `Bearer ${FAKE_READER}`],
    ]);
    fake.taken["9"] = "ana";
    const taken = await call(req("POST", "/api/feedback/inbox", { id: 9, action: "take" }));
    expect([taken.status, taken.body.error]).toEqual([409, expect.stringContaining("taken by ana")]);
  });

  test("the inbox without a reader token says what to add, and a bad body is 400", async () => {
    const r = await call(req("POST", "/api/feedback/inbox", { id: 1, action: "take" }));
    expect(r.status).toBe(409);
    expect(String(r.body.error)).toContain("secret set cm-feedback-reader");
    expect((await call(req("POST", "/api/feedback/inbox", { id: "x", action: "take" }))).status).toBe(400);
    expect((await call(req("POST", "/api/feedback/inbox", { id: 1, action: "delete" }))).status).toBe(400);
  });

  test("Use on all remotes sends this computer's address to each remote and answers per remote", async () => {
    seedNode("noc");
    seedNode("old");
    const url = "https://feedback.example.com"; // test-only; written as is: no request goes there, ssh is faked
    writeFileSync(configPath(), JSON.stringify({ feedbackUrl: url }));
    nodesApiDeps.runSsh = async (alias, remote, opts) => {
      sshCalls.push({ remote, opts });
      return alias === "old-ssh"
        ? { code: 1, stdout: "", stderr: 'error: unknown nodes subcommand "feedback-url"', timedOut: false, authFailed: false }
        : { code: 0, stdout: JSON.stringify({ feedbackUrl: remote[2] }), stderr: "", timedOut: false, authFailed: false };
    };
    const r = await call(req("POST", "/api/feedback/remotes/url", {}));
    expect(r.status).toBe(200);
    expect(r.body.results).toEqual([
      { node: "noc", ok: true, url },
      { node: "old", ok: false, reason: expect.stringContaining("too old") },
    ]);
    expect(sshCalls.map((c) => [c.remote, c.opts.stdin])).toEqual([[["nodes", "feedback-url", url], undefined], [["nodes", "feedback-url", url], undefined]]);
  });

  test("Use on all remotes refuses a localhost address, which would point each remote at itself", async () => {
    seedNode("noc");
    const r = await call(req("POST", "/api/feedback/remotes/url", {})); // setupFeedbackEnv saved http://127.0.0.1:<port>
    expect([r.status, r.body.code]).toEqual([400, "loopback-url"]);
    expect(String(r.body.error)).toContain("localhost address");
    expect(sshCalls).toEqual([]);
  });

  test("Use on all remotes is refused through a tunnel: the remotes belong to the computer itself", async () => {
    seedNode("noc");
    const tunnel = `localhost:${PORT + 1}`;
    const r = await call(req("POST", "/api/feedback/remotes/url", {}, { host: tunnel, origin: `http://${tunnel}` }));
    expect([r.status, r.body.code]).toEqual([403, "local-only"]);
    expect(sshCalls).toEqual([]);
  });

  test("Send now answers with the queue", async () => {
    const s = await call(req("POST", "/api/feedback/send", {}));
    expect(s.body).toMatchObject({ sent: 0, queue: { waiting: 0 } });
  });
});

// Ask the manager, the item route and the enriched inbox. The report server is a local one that also answers the detail route (the shared fake does not).
describe("ask the manager about a report", () => {
  const sent: Record<string, unknown>[] = [];
  const captured: Record<string, unknown>[] = [];
  let hostDown = false;
  let srv: ReturnType<typeof Bun.serve>;
  let host: { stop(): void };
  const row = (id: number, project: string) => ({ id, kind: "bug", title: `crash ${id}`, status: "new", project, machine: "m", cmVersion: "3.28", count: 2, labels: [], claimedBy: null, createdAt: 1, updatedAt: 2 });
  const reports: Record<number, ReturnType<typeof row>> = {};

  beforeEach(async () => {
    sent.length = captured.length = 0;
    hostDown = false;
    srv = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch: (r) => {
        const u = new URL(r.url);
        const m = /^\/v1\/inbox\/(\d+)$/.exec(u.pathname);
        if (m && reports[Number(m[1])]) return Response.json({ ...reports[Number(m[1])], body: "it crashes\u001b[31m when I open the cart", note: null, occurrences: [{ body: "again", cmVersion: "3.28", createdAt: 5 }], comments: [] });
        if (u.pathname === "/v1/inbox") return Response.json({ items: Object.values(reports), nextBefore: null });
        return Response.json({ error: "not found" }, { status: 404 });
      },
    });
    writeFileSync(configPath(), JSON.stringify({ feedbackUrl: `http://127.0.0.1:${srv.port}` }));
    await call(req("PUT", "/api/feedback/token", { token: FAKE_READER }));
    host = serveHost({
      log: () => {},
      handlers: {
        ...HANDLERS,
        send: (a) => { if (hostDown) throw new Error("boom"); sent.push(a as never); return { accepted: true as const }; },
        "tasks.capture": (a) => { captured.push(a as never); return {} as never; },
        "tasks.byMessage": (a) => { if (hostDown) throw new Error("host busy"); return { items: (a.uuids as string[]).slice(0, 1).map((uuid) => ({ uuid, taskId: 12, status: "done", commits: ["abc1234"] })) }; },
      },
    });
  });
  afterEach(() => { host.stop(); srv.stop(true); for (const k of Object.keys(reports)) delete reports[Number(k)]; });

  /** A known project folder, with a manager of its own unless `withManager` is false; returns its key. */
  function project(name: string, withManager = true): string {
    const key = seedProject(name);
    saveState({ version: 1, pins: {}, managers: withManager ? [{ id: ID, cwd: join(home.home, name), pinned: false, status: "waiting", createdAt: "2026-12-01T00:00:00Z", name: "Shop lead" } as never] : [] });
    return key;
  }

  test("Ask sends the report to the project's manager as the owner's request and records the link", async () => {
    reports[7] = row(7, project("shop"));
    const r = await call(req("POST", "/api/feedback/ask", { id: 7 }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ managerId: ID, managerName: "Shop lead" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ managerId: ID, owner: true, uuid: r.body.uuid });
    expect(String(sent[0]!.text)).toContain("Feedback #7");
    expect(String(sent[0]!.text)).toContain("claude-manager feedback show 7");
    expect(String(sent[0]!.text).length).toBeLessThanOrEqual(1900);
    expect(captured[0]).toMatchObject({ managerId: ID, uuid: r.body.uuid });
    expect(readAsks()[7]).toMatchObject({ managerId: ID, uuid: r.body.uuid });
    expect(JSON.stringify(r.body)).not.toContain(FAKE_READER);
  });

  test("with no manager in the folder it answers 409 no-manager with the folder name, and sends nothing", async () => {
    reports[8] = row(8, project("empty", false));
    const r = await call(req("POST", "/api/feedback/ask", { id: 8 }));
    expect([r.status, r.body.code, r.body.folder]).toEqual([409, "no-manager", "empty"]);
    expect(sent).toEqual([]);
    expect(readAsks()).toEqual({});
  });

  test("a bad id is 400; an agent is refused with 409 and nothing is sent", async () => {
    expect((await call(req("POST", "/api/feedback/ask", { id: "x" }))).status).toBe(400);
    expect((await call(req("POST", "/api/feedback/ask", {}))).status).toBe(400);
    reports[7] = row(7, project("shop"));
    expect((await call(agent("POST", "/api/feedback/ask", { id: 7 }))).status).toBe(409);
    expect(sent).toEqual([]);
    expect(readAsks()).toEqual({});
  });

  test("a send the host refuses is an error and is not recorded", async () => {
    reports[7] = row(7, project("shop"));
    hostDown = true;
    expect((await call(req("POST", "/api/feedback/ask", { id: 7 }))).status).toBeGreaterThanOrEqual(400);
    expect(readAsks()).toEqual({});
  });

  test("the item route answers the detail (text cleaned) and refuses a bad or unknown id and an agent", async () => {
    reports[7] = row(7, project("shop"));
    const r = await call(req("GET", "/api/feedback/inbox/item?id=7"));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: 7, body: "it crashes when I open the cart", occurrences: [{ body: "again", cmVersion: "3.28", createdAt: 5 }], comments: [] });
    expect((await call(req("GET", "/api/feedback/inbox/item?id=abc"))).status).toBe(400);
    expect((await call(req("GET", "/api/feedback/inbox/item?id=99"))).status).toBeGreaterThanOrEqual(400);
    expect((await call(agent("GET", "/api/feedback/inbox/item?id=7"))).status).toBe(409);
    expect(JSON.stringify(r.body)).not.toContain(FAKE_READER);
  });

  test("the inbox items carry the place, the ask and its task and commits; unasked items have asked null", async () => {
    const key = project("shop");
    reports[7] = row(7, key);
    reports[8] = row(8, key);
    expect((await call(req("POST", "/api/feedback/ask", { id: 7 }))).status).toBe(200);
    const r = await call(req("GET", "/api/feedback/inbox"));
    const items = r.body.items as { id: number }[];
    const place = { folder: "shop", managerId: ID, managerName: "Shop lead" };
    expect(items.find((i) => i.id === 7)).toMatchObject({ place, asked: { managerId: ID, at: expect.any(Number), task: { id: 12, status: "done", commits: ["abc1234"] } } });
    expect(items.find((i) => i.id === 8)).toMatchObject({ place, asked: null });
    expect(JSON.stringify(r.body)).not.toContain(home.home); // the folder name only, never a path
  });

  test("with the host down the list still answers, with task null", async () => {
    reports[7] = row(7, project("shop"));
    await call(req("POST", "/api/feedback/ask", { id: 7 }));
    hostDown = true;
    const r = await call(req("GET", "/api/feedback/inbox"));
    expect(r.status).toBe(200);
    expect((r.body.items as { asked: unknown }[])[0]!.asked).toMatchObject({ managerId: ID, task: null });
  });
});
