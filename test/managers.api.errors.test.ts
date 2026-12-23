import { describe, expect, test } from "bun:test";
import { clearStoppedByOwner, isStoppedByOwner, markStoppedByOwner } from "../src/host/host.ensure.ts";
import { stageImage } from "../src/server/workspace.upload.ts";
import { ID, LAN, LAN_SESSION, LOOP, OTHER, PORT, TOKEN, UUID, call, calls, h, lastCall, req, useManagersApi } from "./managers.api.fixture.ts";
import { DEVICE_COOKIE, pair, pairCode } from "../src/server/devices.store.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { withHost } from "../src/server/managers.api.ts";
import { routeIdAction } from "../src/server/managers.id.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
useManagersApi();

describe("managers REST, errors", () => {
  test("host down → GETs answer 200 + hostDown, writes keep 503, both with the cause and action start-host", async () => {
    h.host?.stop();
    h.host = null;
    for (const r of [req("GET", "/api/managers"), req("GET", `/api/managers/${ID}`), req("GET", "/api/approvals")]) {
      const res = await call(r);
      expect(res.status).toBe(200);
      expect(res.body.hostDown).toBe(true);
      expect(res.body.action).toBe("start-host");
      expect(String(res.body.error)).toContain("claude-manager host");
    }
    // Starting or continuing a chat starts the host instead (withHost below); other writes say it is down.
    for (const r of [req("POST", `/api/managers/${ID}/stop`, {}), req("POST", `/api/managers/${ID}/interrupt`, {})]) {
      const res = await call(r);
      expect(res.status).toBe(503);
      expect(res.body.action).toBe("start-host");
      expect(res.body.hostDown).toBeUndefined();
      expect(String(res.body.error)).toContain("claude-manager host");
    }
  });

  test("after `host stop` the 503 and the list carry hostStoppedByOwner; an owner action clears the marker", async () => {
    markStoppedByOwner();
    expect((await call(req("GET", "/api/managers"))).body.hostStoppedByOwner).toBe(true);
    expect((await call(req("POST", "/api/managers/continue", { sessionId: ID, mode: "resume" }))).body.hostStoppedByOwner).toBeUndefined(); // continue cleared it
    expect(isStoppedByOwner()).toBe(false);
    markStoppedByOwner();
    h.host?.stop();
    h.host = null;
    const down = await call(req("GET", "/api/managers"));
    expect([down.status, down.body.hostDown, down.body.action, down.body.hostStoppedByOwner]).toEqual([200, true, "start-host", true]);
    clearStoppedByOwner();
    expect((await call(req("GET", "/api/managers"))).body.hostStoppedByOwner).toBeUndefined();
  });

  test("a host error status comes through: 404 unknown manager, 409 already answered", async () => {
    const unknown = await call(req("GET", `/api/managers/${OTHER}`));
    expect([unknown.status, unknown.body.error]).toEqual([404, `unknown manager ${OTHER}`]);
    const r = await call(req("POST", "/api/approvals/gone", { decision: "deny" }));
    expect(r).toEqual({ status: 409, body: { error: "already answered by loopback" } });
  });

  test("messages with staged attachments pass their ids to the host; unknown ids never reach it", async () => {
    const id = stageImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]));
    const r = await call(req("POST", `/api/managers/${ID}/messages`, { text: "look", uuid: UUID, attachments: [id] }));
    expect(r.status).toBe(202);
    expect(lastCall()).toEqual({ verb: "send", args: { managerId: ID, text: "look", uuid: UUID, by: "loopback", owner: true, imageIds: [id] } });
  });

  test("bypassPermissions needs confirm: true; without it a 409 and the host is not called, with it the confirm is passed on", async () => {
    const path = `/api/managers/${ID}/permission-mode`;
    calls.length = 0;
    const refused = await call(req("POST", path, { mode: "bypassPermissions" }));
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("Confirm to use it");
    expect(calls).toEqual([]);
    expect((await call(req("POST", path, { mode: "bypassPermissions", confirm: "yes" }))).status).toBe(400);
    await call(req("POST", path, { mode: "bypassPermissions", confirm: true }));
    expect(lastCall()).toEqual({ verb: "permissionMode", args: { managerId: ID, mode: "bypassPermissions", by: "loopback", confirm: true } });
  });

  test("\"Don't ask\" for one task: the same yes, and only from the owner", async () => {
    const path = `/api/managers/${ID}/permission-mode`;
    calls.length = 0;
    expect((await call(req("POST", path, { mode: "bypassPermissions", task: true }))).status).toBe(409);
    expect((await call(req("POST", path, { mode: "plan", task: true }))).status).toBe(400);
    expect((await call(req("POST", path, { mode: "bypassPermissions", confirm: true, task: "yes" }))).status).toBe(400);
    expect((await routeIdAction(path, { mode: "bypassPermissions", confirm: true, task: true }, `manager:${OTHER}`)).status).toBe(403); // an agent
    expect(calls).toEqual([]);
    await call(req("POST", path, { mode: "bypassPermissions", confirm: true, task: true }));
    expect(lastCall()).toEqual({ verb: "permissionMode", args: { managerId: ID, mode: "bypassPermissions", by: "loopback", confirm: true, task: true } });
  });

  test("a phone: \"Don't ask\" for one task is allowed exactly where \"Don't ask\" for good is", async () => {
    const paired = await pair((await pairCode()).code, "phone", "192.168.1.30");
    if (!paired.ok) throw new Error("not paired");
    const phone = (body: object, headers: Record<string, string>, session = LAN_SESSION) => call(new Request(`http://${LAN}:${PORT}/api/managers/${ID}/permission-mode`, {
      method: "POST", body: JSON.stringify(body), headers: { host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, "content-type": "application/json", ...headers },
    }), session, "192.168.1.30").then((r) => r.status);
    const cookie = { cookie: `${DEVICE_COOKIE}=${paired.token}` }, token = { "x-cm-token": TOKEN };
    const both = async (...a: [Record<string, string>, typeof LAN_SESSION?]) => {
      const loose = { mode: "bypassPermissions", confirm: true };
      return [await phone(loose, ...a), await phone({ ...loose, task: true }, ...a)];
    };
    expect(await both(token)).toEqual([401, 401]); // not paired
    expect(await both(cookie)).toEqual([403, 403]); // no write token
    expect(await both({ ...cookie, ...token }, { ...LAN_SESSION, readOnly: true, token: null })).toEqual([403, 403]); // read-only
    expect(await both({ ...cookie, ...token })).toEqual([200, 200]);
    expect(lastCall().args.by).toBe(paired.device.id);
    expect([await phone({ mode: "bypassPermissions" }, { ...cookie, ...token }), await phone({ mode: "bypassPermissions", task: true }, { ...cookie, ...token })]).toEqual([409, 409]); // no yes
  });

  test("bad input → 400 and the host is not called", async () => {
    const base = `/api/managers/${ID}`;
    const bad: [string, unknown][] = [
      [`${base}/messages`, { text: "", uuid: UUID }],
      [`${base}/messages`, { text: "x", uuid: "nope" }],
      [`${base}/messages`, { text: "x", uuid: UUID, attachments: ["6d2e0a62-3333-4444-8555-000000000000"] }],
      [`${base}/messages`, { text: "x", uuid: UUID, attachments: "nope" }],
      [`${base}/permission-mode`, { mode: "yolo" }],
      [`${base}/permission-mode`, {}],
      [`${base}/pin`, {}],
      [`${base}/recover`, { how: "magic" }],
      ["/api/managers", { cwd: "relative/dir" }],
      ["/api/managers", { separate: "yes" }],
      ["/api/managers", { workspace: "yes" }],
      ["/api/managers/continue", { sessionId: ID, mode: "fork", workspace: 1 }],
      ["/api/managers", { agent: "--dangerously-skip-permissions x" }],
      ["/api/managers", { agent: "a".repeat(65) }],
      ["/api/managers", { agent: "../evil" }],
      ["/api/managers", []],
      ["/api/managers/continue", { sessionId: "nope", mode: "resume" }],
      ["/api/managers/continue", { sessionId: ID, mode: "takeover" }],
      ["/api/managers/continue", { sessionId: ID, mode: "fork", cwd: "relative" }],
      ["/api/approvals/ap1", { decision: "maybe" }],
      ["/api/approvals/ap1", { decision: "allow", extra: 1 }],
    ];
    for (const [path, body] of bad) {
      calls.length = 0;
      const r = await call(req("POST", path, body));
      expect([path, r.status]).toEqual([path, 400]);
      expect(calls).toEqual([]);
    }
  });

  test("405 for a method no route serves", async () => {
    expect((await call(req("PUT", `/api/managers/${ID}`, {}))).status).toBe(405);
    expect((await call(req("POST", `/api/managers/${ID}/explode`, {}))).status).toBe(405);
  });
});

describe("managers REST, guards", () => {
  const post = (headers: Record<string, string>) => req("POST", `/api/managers/${ID}/stop`, {}, headers);

  test("write guard: CSRF origin, missing token, read-only → 403; host untouched", async () => {
    calls.length = 0;
    expect((await call(post({ origin: "http://evil.example" }))).status).toBe(403);
    expect((await call(post({ "x-cm-token": "nope" }))).status).toBe(403);
    expect((await call(post({ "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await call(req("POST", "/api/approvals/ap1", { decision: "allow" }, { origin: "http://evil.example" }))).status).toBe(403);
    expect((await call(post({}), { readOnly: true, token: null, access: LOOP.access })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("Host allowlist: a foreign Host → 403", async () => {
    expect((await call(req("GET", "/api/managers", undefined, { host: "evil.example:5757" }))).status).toBe(403);
  });

  test("non-loopback without a device cookie → 401", async () => {
    const lanHost = `${LAN}:${PORT}`;
    const r = new Request(`http://${lanHost}/api/managers`, { headers: { host: lanHost } });
    expect((await call(r, LAN_SESSION, "192.168.1.30")).status).toBe(401);
    const a = new Request(`http://${lanHost}/api/approvals`, { headers: { host: lanHost } });
    expect((await call(a, LAN_SESSION, "192.168.1.30")).status).toBe(401);
  });
});

describe("starting a chat brings a down host up", () => {
  const down = (code = "ENOENT") => new HostDownError("claude-manager host is not running", { cause: Object.assign(new Error(code), { code }) });
  test("a down host is started once and the call asked again", async () => {
    let calls = 0;
    const ensured: unknown[] = [];
    const r = await withHost(async () => (++calls === 1 ? Promise.reject(down()) : "started"), async (o) => (ensured.push(o), { started: true, pid: 7 }));
    expect([r, calls, ensured]).toEqual(["started", 2, [{ allowStart: true, explicit: false }]]);
  });
  test("a host the owner stopped stays stopped; other errors are not retried", async () => {
    let calls = 0;
    await expect(withHost(async () => (calls++, Promise.reject(down())), async () => ({ started: false, pid: 0, stoppedByOwner: true }))).rejects.toThrow("not running");
    expect(calls).toBe(1);
    let ensured = 0;
    await expect(withHost(async () => Promise.reject(new Error("boom")), async () => (ensured++, { started: true, pid: 1 }))).rejects.toThrow("boom");
    expect(ensured).toBe(0);
  });
  test("ECONNREFUSED is retried; a timeout or a closed connection is not, since the chat may have started", async () => {
    const ok = async () => ({ started: true, pid: 1 });
    let calls = 0;
    expect(await withHost(async () => (++calls === 1 ? Promise.reject(down("ECONNREFUSED")) : "ok"), ok)).toBe("ok");
    for (const err of [new HostDownError('claude-manager host did not answer "start" within 5000 ms'), new HostDownError('claude-manager host closed the connection before answering "start"')]) {
      let n = 0;
      let ensured = 0;
      await expect(withHost(async () => (n++, Promise.reject(err)), async () => (ensured++, { started: true, pid: 1 }))).rejects.toBe(err);
      expect([n, ensured]).toEqual([1, 0]);
    }
  });
});
