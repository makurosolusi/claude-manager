import { afterEach, describe, expect, test } from "bun:test";
import { ADMIN, DEV_A, makeServer } from "./helpers.ts";

let s: ReturnType<typeof makeServer>;
afterEach(() => s.close());

const post = async (project: string, title: string) =>
  ((await (await s.call("POST", "/v1/feedback", { body: { kind: "bug", title, project } })).json()) as { id: number }).id;
const act = (token: string, id: number, action: string, body?: unknown) => s.call("POST", `/v1/inbox/${id}/${action}`, { token, body });
const list = async (token: string, q = "") => ((await (await s.call("GET", `/v1/inbox${q}`, { token })).json()) as { items: { id: number; status: string; claimedBy: string | null }[] }).items;

describe("scope", () => {
  test("a reader sees its projects and owned ones; '*' sees everything; old items are for '*' only", async () => {
    s = makeServer();
    const a = await post("proj-a", "in a");
    const b = await post("proj-b", "in b");
    s.db.query("INSERT INTO feedback (kind,title,body,cm_version,os,device,fingerprint,created_at,updated_at) VALUES ('bug','old','','','','d','fp-oldoldold',1,1)").run();
    const old = (s.db.query("SELECT MAX(id) AS id FROM feedback").get() as { id: number }).id;
    const ra = await s.reader("only-a", ["proj-a"]);
    const all = await s.reader("all", ["*"]);
    expect((await list(ra)).map((i) => i.id)).toEqual([a]);
    expect((await list(all)).map((i) => i.id)).toEqual([old, b, a]);
    expect((await list(all, "?project=proj-b")).map((i) => i.id)).toEqual([b]);
    expect((await s.call("GET", `/v1/inbox/${b}`, { token: ra })).status).toBe(404);
    expect((await act(ra, b, "claim")).status).toBe(404);
    expect((await s.call("GET", `/v1/inbox/${old}`, { token: ra })).status).toBe(404);
    // owning a project makes it visible although it is not in the scope
    await s.call("PUT", "/v1/admin/owners/proj-b", { token: ADMIN, body: { tokens: ["only-a"] } });
    expect((await list(ra)).map((i) => i.id)).toEqual([b, a]);
  });
  test("/v1/me, no hashes in the answer, device and missing tokens get 401", async () => {
    s = makeServer();
    const id = await post("proj-a", "x");
    const ra = await s.reader("only-a", ["proj-a"]);
    expect(await (await s.call("GET", "/v1/me", { token: ra })).json()).toEqual({ name: "only-a", projects: ["proj-a"], owns: [], admin: false });
    expect(await (await s.call("GET", "/v1/me", { token: ADMIN })).json()).toMatchObject({ projects: ["*"], admin: true });
    expect(JSON.stringify(await (await s.call("GET", `/v1/inbox/${id}`, { token: ra })).json())).not.toContain("_hash");
    for (const token of [DEV_A, undefined, "wrong-token-0123456789"]) expect((await s.call("GET", "/v1/inbox", { token })).status).toBe(401);
  });
});

describe("claim", () => {
  test("two parallel claims: one 200, one 409 naming the holder", async () => {
    s = makeServer();
    const id = await post("proj-a", "x");
    const r1 = await s.reader("one", ["proj-a"]);
    const r2 = await s.reader("two", ["proj-a"]);
    const [x, y] = await Promise.all([act(r1, id, "claim"), act(r2, id, "claim")]);
    const codes = [x.status, y.status].sort();
    expect(codes).toEqual([200, 409]);
    const loser = x.status === 409 ? x : y;
    const winner = x.status === 200 ? "one" : "two";
    expect(await loser.json()).toMatchObject({ code: "taken", claimedBy: winner, error: `taken by ${winner}` });
  });
  test("the first claimer becomes owner; another reader of that project then gets 403 not-owner; the admin may", async () => {
    s = makeServer();
    const [i1, i2] = [await post("proj-a", "one"), await post("proj-a", "two")];
    const r1 = await s.reader("one", ["proj-a"]);
    const r2 = await s.reader("two", ["*"]);
    expect((await act(r1, i1, "claim")).status).toBe(200);
    const denied = await act(r2, i2, "claim");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "not-owner", owners: ["one"] });
    expect(await (await s.call("GET", "/v1/me", { token: r1 })).json()).toMatchObject({ owns: ["proj-a"] });
    expect((await act(ADMIN, i2, "claim")).status).toBe(200);
  });
  test("a '*' reader does not become owner; a reader with the project in its own scope does", async () => {
    s = makeServer();
    const [i1, i2, i3] = [await post("proj-a", "one"), await post("proj-a", "two"), await post("proj-a", "three")];
    const star = await s.reader("star", ["*"]);
    const scoped = await s.reader("scoped", ["proj-a"]);
    expect((await act(star, i1, "claim")).status).toBe(200);
    expect(s.db.query("SELECT COUNT(*) AS n FROM project_owner").get()).toEqual({ n: 0 });
    expect((await act(scoped, i2, "claim")).status).toBe(200);
    expect(s.db.query("SELECT token_name FROM project_owner").all()).toEqual([{ token_name: "scoped" }]);
    expect((await act(star, i3, "claim")).status).toBe(403);
  });
  test("release: only the holder or admin; then the item is claimable again", async () => {
    s = makeServer();
    const id = await post("proj-a", "x");
    const r1 = await s.reader("one", ["proj-a"]);
    const r2 = await s.reader("two", ["proj-a"]);
    await act(r1, id, "claim");
    expect((await act(r2, id, "release")).status).toBe(403);
    expect((await act(r1, id, "release")).status).toBe(200);
    expect((await list(r1, "?status=new")).map((i) => i.id)).toEqual([id]);
    expect((await act(r1, id, "release")).status).toBe(409);
  });
  test("resolve: holder only when claimed; a new item can be claimed and resolved in one step; comments", async () => {
    s = makeServer();
    const [i1, i2] = [await post("proj-a", "one"), await post("proj-a", "two")];
    const r1 = await s.reader("one", ["proj-a"]);
    const r2 = await s.reader("two", ["proj-a"]);
    await act(r1, i1, "claim");
    expect((await act(r2, i1, "resolve", { note: "no" })).status).toBe(403);
    expect((await act(r1, i1, "resolve", { note: "fixed in 3.23" })).status).toBe(200);
    const one = (await (await s.call("GET", `/v1/inbox/${i1}`, { token: r1 })).json()) as { status: string; note: string };
    expect(one).toMatchObject({ status: "done", note: "fixed in 3.23" });
    expect((await act(r1, i2, "resolve")).status).toBe(200);
    expect((await list(r1, "?status=done")).map((i) => i.claimedBy)).toEqual(["one", "one"]);
    expect((await act(r1, i2, "resolve")).status).toBe(409);
    expect((await act(r1, i1, "comments", { body: "thanks" })).status).toBe(200);
    expect((await act(r1, i1, "comments", { body: "" })).status).toBe(400);
    const got = (await (await s.call("GET", `/v1/inbox/${i1}`, { token: r1 })).json()) as { comments: { author: string; body: string }[] };
    expect(got.comments).toMatchObject([{ author: "one", body: "thanks" }]);
  });
  test("an unknown action or id answers 404", async () => {
    s = makeServer();
    const r1 = await s.reader("one", ["*"]);
    expect((await act(r1, 1, "explode")).status).toBe(404);
    expect((await act(r1, 999, "claim")).status).toBe(404);
  });
});
