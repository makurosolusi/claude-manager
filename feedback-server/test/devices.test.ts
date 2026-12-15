import { afterEach, describe, expect, test } from "bun:test";
import { hashToken } from "../src/devices.ts";
import { ADMIN, DEV_A, makeServer } from "./helpers.ts";

let s: ReturnType<typeof makeServer>;
const fresh = () => (s = makeServer());
afterEach(() => s.close());

const valid = { kind: "bug", title: "Crash on start", body: "stack", cmVersion: "3.20.1", os: "darwin" };
const enroll = async (name: unknown, token = ADMIN) => s.call("POST", "/v1/devices", { token, body: { name } });

describe("POST /v1/devices", () => {
  test("an admin enrolls a device; its token posts reports under that name; only a hash is stored", async () => {
    fresh();
    const r = await enroll("office-pc");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const { name, token } = (await r.json()) as { name: string; token: string };
    expect(name).toBe("office-pc");
    expect(token.length).toBeGreaterThanOrEqual(40);
    const post = await s.call("POST", "/v1/feedback", { token, body: valid });
    expect(post.status).toBe(200);
    const { id } = (await post.json()) as { id: number };
    const got = (await (await s.call("GET", `/v1/feedback/${id}`, { token: ADMIN })).json()) as { device: string };
    expect(got.device).toBe("office-pc");
    const rows = s.db.query("SELECT name, token_hash FROM device").all() as { name: string; token_hash: string }[];
    expect(rows).toEqual([{ name: "office-pc", token_hash: hashToken(token) }]);
    expect(JSON.stringify(rows)).not.toContain(token);
    // An enrolled device token is a device, not an admin.
    expect((await s.call("GET", "/v1/feedback", { token })).status).toBe(403);
  });

  test("a device token gets 403, no token 401, and a bad name 400", async () => {
    fresh();
    expect((await enroll("x", DEV_A)).status).toBe(403);
    expect((await s.call("POST", "/v1/devices", { body: { name: "x" } })).status).toBe(401);
    for (const bad of ["", "has space", "a:b", "x".repeat(41), 7, null]) expect((await enroll(bad)).status).toBe(400);
    expect((await s.call("POST", "/v1/devices", { token: ADMIN, raw: "{" })).status).toBe(400);
    expect(s.db.query("SELECT COUNT(*) AS n FROM device").get()).toEqual({ n: 0 });
  });

  test("enrolling the same name again replaces its token: the old one gets 401", async () => {
    fresh();
    const first = ((await (await enroll("vps")).json()) as { token: string }).token;
    const second = ((await (await enroll("vps")).json()) as { token: string }).token;
    expect(second).not.toBe(first);
    expect((await s.call("POST", "/v1/feedback", { token: first, body: valid })).status).toBe(401);
    expect((await s.call("POST", "/v1/feedback", { token: second, body: valid })).status).toBe(200);
    expect(s.db.query("SELECT COUNT(*) AS n FROM device").get()).toEqual({ n: 1 });
  });

  test("a name listed in FEEDBACK_DEVICE_TOKENS is refused (409): enrolling could not revoke its env token", async () => {
    fresh();
    const r = await enroll("phone");
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "phone is set in the server env; remove it there first, or enroll under another name" });
    expect(s.db.query("SELECT COUNT(*) AS n FROM device").get()).toEqual({ n: 0 });
    expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid })).status).toBe(200);
  });

  test("env devices keep working, and no token reaches the log", async () => {
    fresh();
    const { token } = (await (await enroll("lab")).json()) as { token: string };
    expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid })).status).toBe(200);
    await s.call("POST", "/v1/feedback", { token, body: { ...valid, title: "Other" } });
    await Bun.sleep(20);
    const log = s.logs.join("\n");
    expect(log).toContain("POST /v1/devices 200");
    for (const t of [ADMIN, DEV_A, token]) expect(log).not.toContain(t);
  });
});
