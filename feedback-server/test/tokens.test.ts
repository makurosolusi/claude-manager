import { afterEach, describe, expect, test } from "bun:test";
import { ADMIN, DEV_A, makeServer } from "./helpers.ts";

let s: ReturnType<typeof makeServer>;
afterEach(() => s.close());

describe("reader tokens", () => {
  test("the token is answered once with no-store and only its hash is stored", async () => {
    s = makeServer();
    const r = await s.call("POST", "/v1/admin/tokens", { token: ADMIN, body: { name: "laptop", projects: ["*"] } });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const made = (await r.json()) as { id: number; token: string };
    expect(made.token.length).toBeGreaterThan(30);
    const stored = JSON.stringify(s.db.query("SELECT * FROM reader_token").all());
    expect(stored).not.toContain(made.token);
    const listed = JSON.stringify(await (await s.call("GET", "/v1/admin/tokens", { token: ADMIN })).json());
    expect(listed).not.toContain(made.token);
    expect(listed).toContain("laptop");
    expect((await s.call("POST", "/v1/admin/tokens", { token: ADMIN, body: { name: "laptop", projects: [] } })).status).toBe(409);
  });
  test("admin routes need the admin token; bad bodies get 400", async () => {
    s = makeServer();
    const rd = await s.reader("rd", ["*"]);
    for (const token of [undefined, DEV_A, rd]) {
      const r = await s.call("GET", "/v1/admin/tokens", { token });
      expect(r.status).toBe(token === undefined ? 401 : 403);
    }
    for (const name of ["admin", "Owner", "ADMIN"]) expect((await s.call("POST", "/v1/admin/tokens", { token: ADMIN, body: { name, projects: [] } })).status).toBe(400);
    for (const body of [{ name: "bad name!" }, { name: "x", projects: ["a b"] }, { name: "x", projects: "*" }, []]) {
      expect((await s.call("POST", "/v1/admin/tokens", { token: ADMIN, body })).status).toBe(400);
    }
    expect((await s.call("PUT", "/v1/admin/intake", { token: ADMIN, body: { state: "weird" } })).status).toBe(400);
    expect((await s.call("GET", "/v1/admin/nope", { token: ADMIN })).status).toBe(404);
  });
  test("revoking stops the token, releases its claims and drops its ownerships", async () => {
    s = makeServer();
    const rd = await s.reader("rd", ["p1"]);
    const keep = await s.reader("keep", ["p1"]);
    const id = ((await (await s.call("POST", "/v1/feedback", { body: { kind: "bug", title: "x", project: "p1" } })).json()) as { id: number }).id;
    expect((await s.call("POST", `/v1/inbox/${id}/claim`, { token: rd })).status).toBe(200);
    const tokenId = (s.db.query("SELECT id FROM reader_token WHERE name = 'rd'").get() as { id: number }).id;
    expect((await s.call("DELETE", `/v1/admin/tokens/${tokenId}`, { token: ADMIN })).status).toBe(200);
    expect((await s.call("GET", "/v1/me", { token: rd })).status).toBe(401);
    expect(s.db.query("SELECT status, claimed_by FROM feedback WHERE id = ?").get(id)).toEqual({ status: "new", claimed_by: null });
    expect(s.db.query("SELECT COUNT(*) AS n FROM project_owner").get()).toEqual({ n: 0 });
    expect((await s.call("POST", `/v1/inbox/${id}/claim`, { token: keep })).status).toBe(200);
    expect((await s.call("DELETE", `/v1/admin/tokens/${tokenId}`, { token: ADMIN })).status).toBe(404);
  });
  test("owners can be set by admin and must be known tokens", async () => {
    s = makeServer();
    await s.reader("rd", ["*"]);
    expect((await s.call("PUT", "/v1/admin/owners/p1", { token: ADMIN, body: { tokens: ["rd"] } })).status).toBe(200);
    expect(await (await s.call("GET", "/v1/admin/owners", { token: ADMIN })).json()).toEqual({ owners: { p1: ["rd"] } });
    expect((await s.call("PUT", "/v1/admin/owners/p1", { token: ADMIN, body: { tokens: ["ghost"] } })).status).toBe(404);
    expect((await s.call("PUT", "/v1/admin/owners/p1", { token: ADMIN, body: { tokens: [] } })).status).toBe(200);
    expect(await (await s.call("GET", "/v1/admin/owners", { token: ADMIN })).json()).toEqual({ owners: {} });
  });
});
