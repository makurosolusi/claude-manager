import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import type { SshResult } from "../src/nodes/nodes.ssh.ts";
import { markActor } from "../src/server/access.guard.ts";
import { nodesApiDeps } from "../src/server/nodes.api.ts";
import { STATUS_TIMEOUT_MS } from "../src/nodes/nodes.service.ts";
import { sshHostsDeps, TEST_REPLY_MAX_BYTES, TEST_TIMEOUT_MS } from "../src/server/remotes.test.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { call, h, req, TOKEN } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const realSsh = nodesApiDeps.runSsh;
let calls: { alias: string; remote: string[] }[];
let answer: Partial<SshResult>;
let seenTimeout = 0;
const post = (body: unknown) => call(req("POST", "/api/remotes/_test", body));
const OK = JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", claudeSignedIn: true, dashboard: { port: 5757, running: true } });

beforeEach(() => {
  h.db = openDb(); calls = []; answer = { stdout: OK };
  nodesApiDeps.runSsh = async (alias, remote, o) => { seenTimeout = o.timeoutMs; calls.push({ alias, remote }); return { code: 0, stdout: "", stderr: "", timedOut: false, authFailed: false, ...answer }; };
});
afterEach(() => { nodesApiDeps.runSsh = realSsh; h.db.close(); });

describe("POST /api/remotes/_test", () => {
  test("runs nodes status --json and returns the cleaned status", async () => {
    const r = await post({ alias: "noc-1" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, kind: null, status: { version: "3.1.0", signedIn: true, dashboardPort: 5757 } });
    expect(calls).toEqual([{ alias: "noc-1", remote: ["nodes", "status", "--json"] }]);
  });
  test("explains a real ssh failure", async () => {
    answer = { code: 255, stderr: "ssh: Could not resolve hostname noc: Name or service not known" };
    expect((await post({ alias: "noc" })).body).toMatchObject({ ok: false, kind: "dns", status: null });
  });
  test("gives a first connection more time than the 15 s status check", async () => {
    seenTimeout = 0;
    await post({ alias: "noc-1" });
    expect(seenTimeout).toBe(TEST_TIMEOUT_MS);
    expect(TEST_TIMEOUT_MS).toBeGreaterThan(STATUS_TIMEOUT_MS);
  });
  test("an agent caller gets 403 and no ssh runs", async () => {
    const r = req("POST", "/api/remotes/_test", { alias: "noc" });
    markActor(r, "manager:abc");
    expect((await call(r)).status).toBe(403);
    expect(calls).toEqual([]);
  });
  test("bad alias or body is 400 and runs no ssh", async () => {
    expect((await post({ alias: "-oProxyCommand=x" })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect(calls).toEqual([]);
  });
  test("an oversized or non-status reply is not trusted", async () => {
    answer = { stdout: JSON.stringify({ protocol: 1, pad: "x".repeat(TEST_REPLY_MAX_BYTES) }) };
    expect((await post({ alias: "noc" })).body).toMatchObject({ ok: false, kind: "unknown", status: null, detail: "the reply was too large" });
    answer = { stdout: "<html><b>login</b></html>" };
    const r = await post({ alias: "noc" });
    expect(r.body).toMatchObject({ ok: false, kind: "unknown", status: null });
    expect(JSON.stringify(r.body)).not.toContain("<html>");
  });
  test("a remote's markup in the version is cleaned to a short plain string", async () => {
    answer = { stdout: JSON.stringify({ protocol: 1, nodeVersion: `\x1b[31m${"9".repeat(100)}` }) };
    const v = ((await post({ alias: "noc" })).body.status as { version: string }).version;
    expect(v.length).toBeLessThanOrEqual(40);
    expect(v).not.toContain("\x1b");
  });
  test("GET is 405", async () => {
    expect((await call(req("GET", "/api/remotes/_test", undefined, { "x-cm-token": TOKEN }))).status).toBe(405);
  });
});

describe("POST /api/remotes/_hosts", () => {
  const realNames = sshHostsDeps.names;
  beforeEach(() => { sshHostsDeps.names = async () => ["build-box"]; });
  afterEach(() => { sshHostsDeps.names = realNames; setPrivacy(false); });
  const ask = () => req("POST", "/api/remotes/_hosts", {});

  test("returns the names and connects to nothing", async () => {
    expect((await call(ask())).body).toEqual({ hosts: ["build-box"] });
    expect(calls).toEqual([]);
  });
  test("privacy mode sends no name", async () => {
    setPrivacy(true);
    expect((await call(ask())).body).toEqual({ hosts: [] });
  });
  test("an agent, or a request without the write token, gets no name", async () => {
    const agent = ask();
    markActor(agent, "manager:abc");
    expect((await call(agent)).status).toBe(403);
    const bare = await call(req("GET", "/api/remotes/_hosts", undefined, { "x-cm-token": TOKEN }));
    expect(bare.status).toBe(405);
    expect(JSON.stringify(bare.body)).not.toContain("build-box");
  });
});
