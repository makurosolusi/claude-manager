import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { readDeviceMap } from "../src/feedback/feedback.tokens.ts";
import { ADMIN_TOKEN_NAME, DEVICE_TOKEN_NAME } from "../src/feedback/feedback.types.ts";
import { readVaultValue } from "../src/feedback/feedback.vault.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { SshOpts, SshResult } from "../src/nodes/nodes.ssh.ts";
import { markActor } from "../src/server/access.guard.ts";
import { nodesApiDeps } from "../src/server/nodes.api.ts";
import { call, h, LAN, LAN_SESSION, PORT, req as baseReq, TOKEN as DASH_TOKEN } from "./managers.api.fixture.ts";
import { FAKE_ADMIN, setupFeedbackEnv, startFakeServer } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Settings › Feedback API: owner only (409 for an agent), this computer or the owner's tunnel only (403), and no answer
// carries a token except Generate and Apply's new device line.

useTempHome();
const TOKEN = "Pasted_token-0123456789abcdefXYZ"; // test-only
const realSsh = nodesApiDeps.runSsh;
let health: ReturnType<typeof Bun.serve>;
let restore: () => void;
let sshCalls: { remote: string[]; opts: SshOpts }[];

beforeEach(() => {
  h.db = openDb();
  health = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => (new URL(r.url).pathname === "/health" ? Response.json({ ok: true }) : new Response("no", { status: 401 })) });
  restore = setupFeedbackEnv(`http://127.0.0.1:${health.port}`, {}).restore;
  sshCalls = [];
  nodesApiDeps.runSsh = async (_alias, remote, opts) => { sshCalls.push({ remote, opts }); return { code: 0, stdout: '{"stored":true}', stderr: "", timedOut: false, authFailed: false } satisfies SshResult; };
});
afterEach(() => { nodesApiDeps.runSsh = realSsh; restore(); void health.stop(true); h.db.close(); });

/** A dashboard request; a GET carries the page token as the Settings page sends it. */
const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => baseReq(method, path, body, method === "GET" ? { "x-cm-token": DASH_TOKEN, ...headers } : headers);
const agent = (method: string, path: string, body?: unknown) => { const r = req(method, path, body); markActor(r, "manager:abc"); return r; };
const seedNode = (name: string) => { const d = openNodesDb(); d.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'ok')", [name, `${name}-ssh`]); d.close(); };

describe("who may use /api/feedback", () => {
  const ROUTES: [string, string, unknown?][] = [
    ["GET", "/api/feedback"], ["PUT", "/api/feedback/token", { which: "device", token: TOKEN }], ["DELETE", "/api/feedback/token?which=device"],
    ["POST", "/api/feedback/test", { which: "url" }], ["POST", "/api/feedback/send", {}], ["POST", "/api/feedback/notice/seen", {}],
    ["POST", "/api/feedback/generate", {}], ["POST", "/api/feedback/remotes/apply", {}], ["POST", "/api/feedback/remotes/url", {}],
    ["PUT", "/api/feedback/role", { node: "noc", role: "reporter" }], ["POST", "/api/feedback/enroll", {}],
  ];

  test("an agent gets 409 on every route, and nothing is stored", async () => {
    for (const [m, p, b] of ROUTES) expect([m, p, (await call(agent(m, p, b))).status]).toEqual([m, p, 409]);
    expect(await readVaultValue(DEVICE_TOKEN_NAME)).toBeNull();
    expect(sshCalls).toEqual([]);
  });

  test("another machine (LAN, refused before or at the route) or a proxied request is refused", async () => {
    for (const [m, p, b] of ROUTES) {
      expect([m, p, (await call(req(m, p, b, { "x-forwarded-for": "10.0.0.2" }))).status]).toEqual([m, p, 403]);
      const lan = req(m, p, b, { host: `${LAN}:5757`, ...(m === "GET" ? {} : { origin: `http://${LAN}:5757` }) });
      expect([401, 403]).toContain((await call(lan, LAN_SESSION, "192.168.1.30")).status);
    }
    expect(await readVaultValue(DEVICE_TOKEN_NAME)).toBeNull();
  });
});

describe("the owner's routes", () => {
  test("GET shows set/not set, the admin flag and the remotes, never a token", async () => {
    seedNode("noc");
    expect((await call(req("PUT", "/api/feedback/token", { which: "device", token: TOKEN }))).body).toEqual({ saved: true });
    const r = await call(req("GET", "/api/feedback"));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ url: `http://127.0.0.1:${health.port}`, device: { set: true }, admin: { set: false }, isNode: false, remotes: [{ name: "noc", hasToken: false, role: null }] });
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    expect(await readVaultValue(DEVICE_TOKEN_NAME)).toBe(TOKEN);
  });

  test("a role and Enroll: Admin needs the admin token here (409 not-admin); answers, the view and the console never carry a token", async () => {
    seedNode("noc");
    const logged: unknown[] = [];
    const spies = (["log", "warn", "error", "info"] as const).map((m) => spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a)));
    const fake = startFakeServer();
    try {
      const denied = await call(req("PUT", "/api/feedback/role", { node: "noc", role: "admin" }));
      expect([denied.status, denied.body.code]).toEqual([409, "not-admin"]);
      expect((await call(req("PUT", "/api/feedback/role", { node: "noc", role: "boss" }))).status).toBe(400);
      expect((await call(req("PUT", "/api/feedback/role", { node: "ghost", role: "reporter" }))).status).toBe(404);
      expect(sshCalls).toEqual([]);
      restore();
      restore = setupFeedbackEnv(fake.url, { [ADMIN_TOKEN_NAME]: FAKE_ADMIN }).restore;
      const role = await call(req("PUT", "/api/feedback/role", { node: "noc", role: "admin" }));
      expect(role.body).toEqual({ node: "noc", role: "admin", results: [{ node: "noc", ok: true }], line: null });
      const map = await readDeviceMap();
      expect(JSON.parse(sshCalls[0]!.opts.stdin!)).toEqual({ device: map.noc, admin: FAKE_ADMIN });
      const remote = await call(req("POST", "/api/feedback/enroll", { node: "noc" }));
      expect(remote.body).toEqual({ results: [{ node: "noc", ok: true }], line: null });
      expect(fake.enrolled).toEqual(["noc", "noc"]);
      const self = await call(req("POST", "/api/feedback/enroll", {}));
      expect(self.body).toMatchObject({ enrolled: true, sent: 0, queue: { waiting: 0 } });
      const view = await call(req("GET", "/api/feedback"));
      expect(view.body).toMatchObject({ device: { set: true }, admin: { set: true }, remotes: [{ name: "noc", hasToken: true, role: "admin" }] });
      fake.enrollStatus = 404;
      const old = await call(req("POST", "/api/feedback/enroll", {}));
      expect([old.status, old.body.code]).toEqual([409, "enroll-unsupported"]);
      const answers = JSON.stringify([role.body, remote.body, self.body, view.body, old.body, logged]);
      for (const t of [FAKE_ADMIN, ...fake.devices, ...Object.values(await readDeviceMap())]) expect(answers).not.toContain(t);
    } finally {
      fake.stop();
      for (const s of spies) s.mockRestore();
    }
  });

  test("a malformed token is refused without echoing it; DELETE removes a token", async () => {
    const bad = "short,with:" + "x".repeat(20);
    const r = await call(req("PUT", "/api/feedback/token", { which: "admin", token: bad }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).not.toContain(bad);
    expect((await call(req("PUT", "/api/feedback/token", { which: "nope", token: TOKEN }))).status).toBe(400);
    await call(req("PUT", "/api/feedback/token", { which: "admin", token: TOKEN }));
    expect(await readVaultValue(ADMIN_TOKEN_NAME)).toBe(TOKEN);
    expect((await call(req("DELETE", "/api/feedback/token?which=admin"))).body).toEqual({ removed: true });
    expect(await readVaultValue(ADMIN_TOKEN_NAME)).toBeNull();
    expect((await call(req("DELETE", "/api/feedback/token"))).status).toBe(400);
  });

  test("Test checks the URL live against /health, and a pasted token that the server refuses gives 401", async () => {
    expect((await call(req("POST", "/api/feedback/test", { which: "url" }))).body).toMatchObject({ ok: true, code: "ok" });
    const dev = await call(req("POST", "/api/feedback/test", { which: "device", token: TOKEN }));
    expect(dev.body).toMatchObject({ ok: false, code: "unauthorized", status: 401 });
    expect(JSON.stringify(dev.body)).not.toContain(TOKEN);
    expect((await call(req("POST", "/api/feedback/test", { which: "url", url: "ftp://x" }))).body).toMatchObject({ code: "bad-url" });
    expect((await call(req("POST", "/api/feedback/test", { which: "everything" }))).status).toBe(400);
  });

  test("Generate shows the lines once and refuses to replace without a confirm", async () => {
    seedNode("noc");
    const g = await call(req("POST", "/api/feedback/generate", {}));
    expect(g.status).toBe(200);
    const lines = g.body.lines as { admin: string; devices: string };
    expect(lines.admin).toMatch(/^FEEDBACK_ADMIN_TOKEN=/);
    expect(lines.devices).toMatch(/noc:/);
    expect((await call(req("POST", "/api/feedback/generate", {}))).status).toBe(409);
    expect((await call(req("POST", "/api/feedback/generate", { replace: true }))).status).toBe(200);
    const view = JSON.stringify((await call(req("GET", "/api/feedback"))).body);
    for (const t of Object.values(await readDeviceMap())) expect(view).not.toContain(t);
  });

  test("Apply sends each remote its token on stdin and answers per remote without tokens", async () => {
    seedNode("noc");
    seedNode("lab");
    const r = await call(req("POST", "/api/feedback/remotes/apply", {}));
    expect(r.status).toBe(200);
    expect(r.body.results).toEqual([{ node: "lab", ok: true }, { node: "noc", ok: true }]);
    const map = await readDeviceMap();
    expect(sshCalls.map((c) => [c.remote, c.opts.stdin])).toEqual([[["nodes", "feedback-token"], map.lab], [["nodes", "feedback-token"], map.noc]]);
    for (const t of Object.values(map)) expect(JSON.stringify(r.body.results)).not.toContain(t);
    expect(r.body.line).toContain(`noc:${map.noc}`);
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

  test("Send now and the delivered notice answer with the queue", async () => {
    const s = await call(req("POST", "/api/feedback/send", {}));
    expect(s.body).toMatchObject({ sent: 0, queue: { waiting: 0 } });
    expect((await call(req("POST", "/api/feedback/notice/seen", {}))).body).toEqual({ ok: true });
  });
});
